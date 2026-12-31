#pragma once

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <optional>
#include <stdexcept>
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
  bool flipY = false;

  bool needsPixelTransform() const {
    return hasCrop || resizeWidth.has_value() || resizeHeight.has_value() ||
           flipY;
  }
};

namespace imagebitmap {

inline size_t packedRowBytes(const ImageData &image) {
  return image.width * 4;
}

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
  const int32_t left = sw < 0 ? sx + sw : sx;
  const int32_t top = sh < 0 ? sy + sh : sy;
  const int32_t cropWidth = sw < 0 ? -sw : sw;
  const int32_t cropHeight = sh < 0 ? -sh : sh;

  ImageData cropped;
  cropped.width = static_cast<size_t>(cropWidth);
  cropped.height = static_cast<size_t>(cropHeight);
  cropped.format = image.format;
  cropped.premultiplied = image.premultiplied;
  cropped.data.assign(cropped.width * cropped.height * 4, 0);

  const int32_t srcWidth = static_cast<int32_t>(image.width);
  const int32_t srcHeight = static_cast<int32_t>(image.height);
  for (int32_t y = 0; y < cropHeight; y++) {
    const int32_t srcY = top + y;
    if (srcY < 0 || srcY >= srcHeight) {
      continue;
    }
    for (int32_t x = 0; x < cropWidth; x++) {
      const int32_t srcX = left + x;
      if (srcX < 0 || srcX >= srcWidth) {
        continue;
      }
      const size_t srcOffset =
          (static_cast<size_t>(srcY) * image.width + static_cast<size_t>(srcX)) *
          4;
      const size_t dstOffset =
          (static_cast<size_t>(y) * cropped.width + static_cast<size_t>(x)) * 4;
      std::copy(image.data.begin() + static_cast<std::ptrdiff_t>(srcOffset),
                image.data.begin() + static_cast<std::ptrdiff_t>(srcOffset + 4),
                cropped.data.begin() + static_cast<std::ptrdiff_t>(dstOffset));
    }
  }
  image = std::move(cropped);
}

// Same bilinear filter as the node test polyfill, so native resize lands
// inside the snapshot tolerance the suite already uses for Chrome.
inline void resize(ImageData &image, size_t width, size_t height) {
  if (width == image.width && height == image.height) {
    return;
  }
  if (image.width == 0 || image.height == 0 || width == 0 || height == 0) {
    image.width = width;
    image.height = height;
    image.data.assign(width * height * 4, 0);
    return;
  }

  ImageData resized;
  resized.width = width;
  resized.height = height;
  resized.format = image.format;
  resized.premultiplied = image.premultiplied;
  resized.data.resize(width * height * 4);

  for (size_t y = 0; y < height; y++) {
    const double srcY = std::min(
        static_cast<double>(image.height - 1),
        std::max(0.0, ((static_cast<double>(y) + 0.5) * image.height) / height -
                          0.5));
    const size_t y0 = static_cast<size_t>(std::floor(srcY));
    const size_t y1 = std::min(image.height - 1, y0 + 1);
    const double fy = srcY - static_cast<double>(y0);
    for (size_t x = 0; x < width; x++) {
      const double srcX = std::min(
          static_cast<double>(image.width - 1),
          std::max(0.0, ((static_cast<double>(x) + 0.5) * image.width) / width -
                            0.5));
      const size_t x0 = static_cast<size_t>(std::floor(srcX));
      const size_t x1 = std::min(image.width - 1, x0 + 1);
      const double fx = srcX - static_cast<double>(x0);
      for (size_t channel = 0; channel < 4; channel++) {
        const double top =
            image.data[(y0 * image.width + x0) * 4 + channel] * (1.0 - fx) +
            image.data[(y0 * image.width + x1) * 4 + channel] * fx;
        const double bottom =
            image.data[(y1 * image.width + x0) * 4 + channel] * (1.0 - fx) +
            image.data[(y1 * image.width + x1) * 4 + channel] * fx;
        resized.data[(y * width + x) * 4 + channel] = static_cast<uint8_t>(
            std::lround(top * (1.0 - fy) + bottom * fy));
      }
    }
  }
  image = std::move(resized);
}

inline void flipVertically(ImageData &image) {
  const size_t rowSize = packedRowBytes(image);
  std::vector<uint8_t> flipped(image.data.size());
  for (size_t y = 0; y < image.height; y++) {
    std::copy(image.data.begin() + static_cast<std::ptrdiff_t>(y * rowSize),
              image.data.begin() +
                  static_cast<std::ptrdiff_t>((y + 1) * rowSize),
              flipped.begin() + static_cast<std::ptrdiff_t>(
                                    (image.height - 1 - y) * rowSize));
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
    return static_cast<size_t>(std::ceil(
        static_cast<double>(image.width) * *options.resizeHeight / image.height));
  }
  return image.width;
}

inline size_t outputHeight(const ImageData &image,
                           const ImageBitmapProcessingOptions &options) {
  if (options.resizeHeight.has_value()) {
    return *options.resizeHeight;
  }
  if (options.resizeWidth.has_value()) {
    return static_cast<size_t>(std::ceil(
        static_cast<double>(image.height) * *options.resizeWidth / image.width));
  }
  return image.height;
}

} // namespace imagebitmap

// Spec order: crop, then resize, then flipY. Alpha conversion stays in
// createImageBitmap, after this, matching the HTML processing model.
inline void applyImageBitmapOptions(ImageData &image,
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
    imagebitmap::resize(image, width, height);
  }
  if (options.flipY) {
    imagebitmap::flipVertically(image);
  }
}

} // namespace rnwgpu
