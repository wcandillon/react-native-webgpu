#pragma once

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <optional>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

#include "PlatformContext.h"

namespace rnwgpu {

// Options that change the pixels createImageBitmap hands back. Parsed on the
// JS thread, then applied after decode so iOS and Android share one path.
struct ImageBitmapProcessingOptions {
  bool hasCrop = false;
  int32_t sx = 0;
  int32_t sy = 0;
  int32_t sw = 0;
  int32_t sh = 0;
  std::optional<uint32_t> resizeWidth;
  std::optional<uint32_t> resizeHeight;
  // resizeQuality "pixelated": nearest neighbour instead of smoothing.
  bool pixelated = false;
  bool flipY = false;

  bool needsPixelTransform() const {
    return hasCrop || resizeWidth.has_value() || resizeHeight.has_value() ||
           flipY;
  }
};

namespace imagebitmap {

// Upper bounds for a cropped or resized bitmap. The sizes come straight from
// JS, so they are checked before anything is allocated: an unchecked
// width * height * 4 can wrap around size_t and yield a buffer that is too
// small. The area limit caps a bitmap at 1 GiB.
constexpr uint64_t kMaxDimension = 65535;
constexpr uint64_t kMaxPixels = 16384ull * 16384ull;

// The byte size of an RGBA8 bitmap; throws when it exceeds the limits above.
inline size_t checkedByteSize(uint64_t width, uint64_t height) {
  if (width > kMaxDimension || height > kMaxDimension ||
      width * height > kMaxPixels) {
    throw std::runtime_error("createImageBitmap: the requested size " +
                             std::to_string(width) + "x" +
                             std::to_string(height) + " is too large");
  }
  return static_cast<size_t>(width * height * 4);
}

inline size_t packedRowBytes(const ImageData &image) { return image.width * 4; }

// Android can hand back rows with padding. Crop and resize assume tightly
// packed RGBA, so strip the padding once before touching pixels.
inline void packTightly(ImageData &image) {
  if (image.height == 0 || image.width == 0) {
    image.data.clear();
    return;
  }
  const size_t packedRow = packedRowBytes(image);
  const size_t packedSize = packedRow * image.height;
  if (image.data.size() == packedSize) {
    return;
  }
  if (image.data.size() < packedSize || image.data.size() % image.height != 0) {
    throw std::runtime_error("createImageBitmap: decoded pixels are truncated");
  }
  const size_t stride = image.data.size() / image.height;
  if (stride < packedRow) {
    throw std::runtime_error("createImageBitmap: decoded row is too small");
  }
  std::vector<uint8_t> packed(packedSize);
  for (size_t y = 0; y < image.height; y++) {
    std::copy(image.data.begin() + static_cast<std::ptrdiff_t>(y * stride),
              image.data.begin() +
                  static_cast<std::ptrdiff_t>(y * stride + packedRow),
              packed.begin() + static_cast<std::ptrdiff_t>(y * packedRow));
  }
  image.data = std::move(packed);
}

// Spec crop: the rectangle can hang off the image or use a negative size.
// Pixels that were never in the source come out transparent black.
inline void crop(ImageData &image, int32_t sx, int32_t sy, int32_t sw,
                 int32_t sh) {
  // 64-bit: sx + sw and -sw can overflow int32_t.
  const int64_t left = std::min<int64_t>(sx, int64_t{sx} + sw);
  const int64_t top = std::min<int64_t>(sy, int64_t{sy} + sh);
  const int64_t cropWidth = std::abs(int64_t{sw});
  const int64_t cropHeight = std::abs(int64_t{sh});

  ImageData cropped;
  cropped.width = static_cast<size_t>(cropWidth);
  cropped.height = static_cast<size_t>(cropHeight);
  cropped.format = image.format;
  cropped.premultiplied = image.premultiplied;
  cropped.data.assign(checkedByteSize(cropped.width, cropped.height), 0);

  // The part of the rectangle that lies inside the image.
  const int64_t x0 = std::max<int64_t>(left, 0);
  const int64_t y0 = std::max<int64_t>(top, 0);
  const int64_t x1 =
      std::min<int64_t>(left + cropWidth, static_cast<int64_t>(image.width));
  const int64_t y1 =
      std::min<int64_t>(top + cropHeight, static_cast<int64_t>(image.height));
  if (x0 < x1) {
    for (int64_t y = y0; y < y1; y++) {
      const auto source = image.data.begin() +
                          static_cast<std::ptrdiff_t>(
                              (y * static_cast<int64_t>(image.width) + x0) * 4);
      std::copy(source, source + static_cast<std::ptrdiff_t>((x1 - x0) * 4),
                cropped.data.begin() +
                    static_cast<std::ptrdiff_t>(
                        ((y - top) * cropWidth + (x0 - left)) * 4));
    }
  }
  image = std::move(cropped);
}

// The source pixels that contribute to one output pixel along one axis.
struct ResizeSpan {
  size_t first = 0;
  std::vector<float> weights;
};

// Nearest neighbour when pixelated. Otherwise bilinear when enlarging, as in
// the node test polyfill, and the average of the covered source pixels when
// shrinking, so that large reductions do not skip pixels and alias. At exactly
// half the size both filters are the same.
inline std::vector<ResizeSpan> resizeSpans(size_t source, size_t destination,
                                           bool pixelated) {
  std::vector<ResizeSpan> spans(destination);
  const double scale = static_cast<double>(source) / destination;
  for (size_t i = 0; i < destination; i++) {
    ResizeSpan &span = spans[i];
    if (pixelated) {
      span.first = std::min(source - 1, static_cast<size_t>((i + 0.5) * scale));
      span.weights = {1.0f};
    } else if (source > destination) {
      const double start = i * scale;
      const double end = std::min<double>(source, (i + 1) * scale);
      span.first = std::min(source - 1, static_cast<size_t>(start));
      const size_t last = std::min(source, static_cast<size_t>(std::ceil(end)));
      for (size_t j = span.first; j < last; j++) {
        const double covered =
            std::min<double>(end, j + 1) - std::max<double>(start, j);
        span.weights.push_back(static_cast<float>(covered / (end - start)));
      }
    } else {
      const double center = std::clamp((i + 0.5) * scale - 0.5, 0.0,
                                       static_cast<double>(source - 1));
      span.first = static_cast<size_t>(center);
      const double fraction = center - span.first;
      span.weights = {static_cast<float>(1.0 - fraction)};
      if (fraction > 0) {
        span.weights.push_back(static_cast<float>(fraction));
      }
    }
  }
  return spans;
}

inline void resize(ImageData &image, size_t width, size_t height,
                   bool pixelated) {
  if (width == image.width && height == image.height) {
    return;
  }
  const size_t byteSize = checkedByteSize(width, height);
  if (image.width == 0 || image.height == 0 || width == 0 || height == 0) {
    image.width = width;
    image.height = height;
    image.data.assign(byteSize, 0);
    return;
  }

  ImageData resized;
  resized.width = width;
  resized.height = height;
  resized.format = image.format;
  resized.premultiplied = image.premultiplied;
  resized.data.resize(byteSize);

  const auto columns = resizeSpans(image.width, width, pixelated);
  const auto rows = resizeSpans(image.height, height, pixelated);

  // Source rows resampled to the output width. Consecutive output rows share
  // at most two source rows, so keeping the last two avoids repeated work.
  struct CachedRow {
    std::optional<size_t> index;
    std::vector<float> pixels;
  };
  CachedRow cache[2];
  auto resampledRow = [&](size_t y) -> const std::vector<float> & {
    CachedRow &row = cache[y % 2];
    if (row.index != y) {
      row.index = y;
      row.pixels.assign(width * 4, 0.0f);
      const uint8_t *source = image.data.data() + y * packedRowBytes(image);
      for (size_t x = 0; x < width; x++) {
        const ResizeSpan &span = columns[x];
        for (size_t i = 0; i < span.weights.size(); i++) {
          const uint8_t *pixel = source + (span.first + i) * 4;
          for (size_t channel = 0; channel < 4; channel++) {
            row.pixels[x * 4 + channel] += pixel[channel] * span.weights[i];
          }
        }
      }
    }
    return row.pixels;
  };

  std::vector<float> sums(width * 4);
  for (size_t y = 0; y < height; y++) {
    const ResizeSpan &span = rows[y];
    std::fill(sums.begin(), sums.end(), 0.0f);
    for (size_t i = 0; i < span.weights.size(); i++) {
      const std::vector<float> &row = resampledRow(span.first + i);
      for (size_t x = 0; x < sums.size(); x++) {
        sums[x] += row[x] * span.weights[i];
      }
    }
    uint8_t *output = resized.data.data() + y * width * 4;
    for (size_t x = 0; x < sums.size(); x++) {
      output[x] =
          static_cast<uint8_t>(std::clamp(sums[x] + 0.5f, 0.0f, 255.0f));
    }
  }
  image = std::move(resized);
}

inline void flipVertically(ImageData &image) {
  const size_t rowSize = packedRowBytes(image);
  std::vector<uint8_t> flipped(image.data.size());
  for (size_t y = 0; y < image.height; y++) {
    std::copy(
        image.data.begin() + static_cast<std::ptrdiff_t>(y * rowSize),
        image.data.begin() + static_cast<std::ptrdiff_t>((y + 1) * rowSize),
        flipped.begin() +
            static_cast<std::ptrdiff_t>((image.height - 1 - y) * rowSize));
  }
  image.data = std::move(flipped);
}

inline size_t outputWidth(const ImageData &image,
                          const ImageBitmapProcessingOptions &options) {
  if (options.resizeWidth.has_value()) {
    return *options.resizeWidth;
  }
  if (options.resizeHeight.has_value()) {
    // Keep the cropped aspect ratio when only one side is given.
    return static_cast<size_t>(std::ceil(static_cast<double>(image.width) *
                                         *options.resizeHeight / image.height));
  }
  return image.width;
}

inline size_t outputHeight(const ImageData &image,
                           const ImageBitmapProcessingOptions &options) {
  if (options.resizeHeight.has_value()) {
    return *options.resizeHeight;
  }
  if (options.resizeWidth.has_value()) {
    return static_cast<size_t>(std::ceil(static_cast<double>(image.height) *
                                         *options.resizeWidth / image.width));
  }
  return image.height;
}

} // namespace imagebitmap

// Spec order: crop, then resize, then flipY. Alpha conversion stays in
// createImageBitmap, after this, matching the HTML processing model.
inline void
applyImageBitmapOptions(ImageData &image,
                        const ImageBitmapProcessingOptions &options) {
  if (!options.needsPixelTransform()) {
    return;
  }
  imagebitmap::packTightly(image);
  if (options.hasCrop) {
    imagebitmap::crop(image, options.sx, options.sy, options.sw, options.sh);
  }
  if (options.resizeWidth.has_value() || options.resizeHeight.has_value()) {
    const size_t width = imagebitmap::outputWidth(image, options);
    const size_t height = imagebitmap::outputHeight(image, options);
    imagebitmap::resize(image, width, height, options.pixelated);
  }
  if (options.flipY) {
    imagebitmap::flipVertically(image);
  }
}

} // namespace rnwgpu
