#include <gtest/gtest.h>

#include <cstdint>
#include <limits>
#include <stdexcept>
#include <vector>

#include "api/ImageBitmapProcessing.h"

namespace {

using rnwgpu::applyImageBitmapOptions;
using rnwgpu::ImageBitmapProcessingOptions;
using rnwgpu::ImageData;

// An opaque image whose red channel holds the given values.
ImageData makeImage(size_t width, size_t height,
                    const std::vector<uint8_t> &reds) {
  ImageData image;
  image.width = width;
  image.height = height;
  image.format = wgpu::TextureFormat::RGBA8Unorm;
  for (const uint8_t red : reds) {
    image.data.insert(image.data.end(), {red, 0, 0, 255});
  }
  return image;
}

std::vector<int> channel(const ImageData &image, size_t offset) {
  std::vector<int> values;
  for (size_t i = offset; i < image.data.size(); i += 4) {
    values.push_back(image.data[i]);
  }
  return values;
}

std::vector<int> reds(const ImageData &image) { return channel(image, 0); }
std::vector<int> alphas(const ImageData &image) { return channel(image, 3); }

ImageBitmapProcessingOptions cropOptions(int32_t sx, int32_t sy, int32_t sw,
                                         int32_t sh) {
  ImageBitmapProcessingOptions options;
  options.hasCrop = true;
  options.sx = sx;
  options.sy = sy;
  options.sw = sw;
  options.sh = sh;
  return options;
}

ImageBitmapProcessingOptions resizeOptions(uint32_t width, uint32_t height) {
  ImageBitmapProcessingOptions options;
  options.resizeWidth = width;
  options.resizeHeight = height;
  return options;
}

TEST(ImageBitmapProcessing, CropsInsideTheImage) {
  auto image = makeImage(3, 2, {1, 2, 3, 4, 5, 6});
  applyImageBitmapOptions(image, cropOptions(1, 0, 2, 2));
  EXPECT_EQ(reds(image), (std::vector<int>{2, 3, 5, 6}));
}

TEST(ImageBitmapProcessing, CropOutsideTheImageIsTransparent) {
  auto image = makeImage(2, 1, {1, 2});
  applyImageBitmapOptions(image, cropOptions(-1, 0, 4, 2));
  EXPECT_EQ(image.width, 4u);
  EXPECT_EQ(image.height, 2u);
  EXPECT_EQ(reds(image), (std::vector<int>{0, 1, 2, 0, 0, 0, 0, 0}));
  EXPECT_EQ(alphas(image), (std::vector<int>{0, 255, 255, 0, 0, 0, 0, 0}));
}

TEST(ImageBitmapProcessing, NegativeCropSizeExtendsLeftAndUp) {
  auto image = makeImage(2, 2, {1, 2, 3, 4});
  applyImageBitmapOptions(image, cropOptions(2, 2, -1, -2));
  EXPECT_EQ(image.width, 1u);
  EXPECT_EQ(reds(image), (std::vector<int>{2, 4}));
}

TEST(ImageBitmapProcessing, ExtremeCropOriginsDoNotOverflow) {
  constexpr int32_t kMin = std::numeric_limits<int32_t>::min();
  constexpr int32_t kMax = std::numeric_limits<int32_t>::max();
  for (const auto &options :
       {cropOptions(kMax, kMax, 2, 2), cropOptions(kMin, kMin, -2, -2)}) {
    auto image = makeImage(1, 1, {9});
    applyImageBitmapOptions(image, options);
    EXPECT_EQ(alphas(image), (std::vector<int>{0, 0, 0, 0}));
  }
}

TEST(ImageBitmapProcessing, RejectsOversizedOutput) {
  constexpr int32_t kMin = std::numeric_limits<int32_t>::min();
  auto image = makeImage(1, 1, {9});
  // 2^31 * 2^31 * 4 wraps to 0 in 64 bits.
  EXPECT_THROW(
      applyImageBitmapOptions(image, resizeOptions(2147483648u, 2147483648u)),
      std::runtime_error);
  EXPECT_THROW(applyImageBitmapOptions(image, cropOptions(0, 0, kMin, kMin)),
               std::runtime_error);
  // Each side is allowed, the area is not.
  EXPECT_THROW(applyImageBitmapOptions(image, resizeOptions(65535, 65535)),
               std::runtime_error);
  // The derived side counts too.
  auto tall = makeImage(1, 2, {1, 2});
  ImageBitmapProcessingOptions widthOnly;
  widthOnly.resizeWidth = 65535;
  EXPECT_THROW(applyImageBitmapOptions(tall, widthOnly), std::runtime_error);
}

TEST(ImageBitmapProcessing, ShrinkingAveragesEveryCoveredPixel) {
  auto image = makeImage(8, 1, {0, 0, 0, 240, 80, 0, 0, 0});
  applyImageBitmapOptions(image, resizeOptions(2, 1));
  EXPECT_EQ(reds(image), (std::vector<int>{60, 20}));
  EXPECT_EQ(alphas(image), (std::vector<int>{255, 255}));

  auto fractional = makeImage(1, 3, {0, 90, 180});
  applyImageBitmapOptions(fractional, resizeOptions(1, 2));
  EXPECT_EQ(reds(fractional), (std::vector<int>{30, 150}));
}

TEST(ImageBitmapProcessing, EnlargingIsBilinear) {
  auto image = makeImage(2, 1, {0, 100});
  applyImageBitmapOptions(image, resizeOptions(4, 1));
  EXPECT_EQ(reds(image), (std::vector<int>{0, 25, 75, 100}));
}

TEST(ImageBitmapProcessing, PixelatedOnlyUsesSourceValues) {
  auto options = resizeOptions(4, 1);
  options.pixelated = true;
  auto image = makeImage(2, 1, {0, 100});
  applyImageBitmapOptions(image, options);
  EXPECT_EQ(reds(image), (std::vector<int>{0, 0, 100, 100}));
}

TEST(ImageBitmapProcessing, DerivesTheMissingSideRoundingUp) {
  auto image = makeImage(3, 2, {1, 2, 3, 4, 5, 6});
  ImageBitmapProcessingOptions options;
  options.resizeWidth = 2;
  applyImageBitmapOptions(image, options);
  EXPECT_EQ(image.width, 2u);
  EXPECT_EQ(image.height, 2u);
}

TEST(ImageBitmapProcessing, CropsThenFlips) {
  auto image = makeImage(1, 3, {1, 2, 3});
  auto options = cropOptions(0, 0, 1, 2);
  options.flipY = true;
  applyImageBitmapOptions(image, options);
  EXPECT_EQ(reds(image), (std::vector<int>{2, 1}));
}

} // namespace
