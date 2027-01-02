#pragma once

#include <algorithm>
#include <cmath>
#include <memory>

#include "webgpu/webgpu_cpp.h"

#include "NativeObject.h"
#include "PlatformContext.h"

namespace rnwgpu {

namespace jsi = facebook::jsi;

// Convert RGBA8 pixel data in place between straight and premultiplied alpha.
// Uses the same integer rounding as the web reference polyfill in the test
// harness (setup.ts, convertAlpha) so the native result is bit-exact with the
// dawn.node client. A no-op when the source and destination representations
// already match.
inline void convertAlpha(uint8_t *data, size_t byteLength,
                         bool sourcePremultiplied,
                         bool destinationPremultiplied) {
  if (sourcePremultiplied == destinationPremultiplied) {
    return;
  }
  for (size_t i = 0; i + 3 < byteLength; i += 4) {
    const uint32_t alpha = data[i + 3];
    for (size_t channel = 0; channel < 3; channel++) {
      const uint32_t value = data[i + channel];
      if (destinationPremultiplied) {
        data[i + channel] = static_cast<uint8_t>((value * alpha + 127) / 255);
      } else if (alpha == 0) {
        data[i + channel] = 0;
      } else {
        const uint32_t straight = (value * 255 + (alpha >> 1)) / alpha;
        data[i + channel] =
            static_cast<uint8_t>(straight > 255 ? 255 : straight);
      }
    }
  }
}

// sRGB / Display-P3 share a transfer curve. Convert encoded 8-bit values by
// decoding to linear light, mapping primaries, then encoding again. The
// matrices are the standard D65 conversions and match Chrome's
// copyExternalImageToTexture() result for saturated sRGB primaries.
inline float srgbEncodedToLinear(float encoded) {
  return encoded <= 0.04045f ? encoded / 12.92f
                             : std::pow((encoded + 0.055f) / 1.055f, 2.4f);
}

inline float linearToSrgbEncoded(float linear) {
  const float value = std::max(linear, 0.f);
  return value <= 0.0031308f ? 12.92f * value
                             : 1.055f * std::pow(value, 1.f / 2.4f) - 0.055f;
}

inline uint8_t encodeChannel(float encoded) {
  const float clamped = std::min(1.f, std::max(0.f, encoded));
  return static_cast<uint8_t>(std::lround(clamped * 255.f));
}

inline void convertSrgbToDisplayP3(float &r, float &g, float &b) {
  const float lr = srgbEncodedToLinear(r);
  const float lg = srgbEncodedToLinear(g);
  const float lb = srgbEncodedToLinear(b);
  r = linearToSrgbEncoded(0.8225927346396333f * lr + 0.17753395391498755f * lg);
  g = linearToSrgbEncoded(0.033199600522200376f * lr +
                          0.9667835234236242f * lg);
  b = linearToSrgbEncoded(0.017085348870511323f * lr +
                          0.07239574060106226f * lg + 0.9103014761902454f * lb);
}

// Encode ImageBitmap pixels for copyExternalImageToTexture(). The bitmap does
// not keep a color profile (createImageBitmap still ignores
// colorSpaceConversion), so the stored bytes are treated as sRGB, which is
// also the copy's default destination colorSpace. Display-P3 asks for a
// primaries conversion. Color conversion runs on un-premultiplied channels.
inline void convertDestinationEncoding(uint8_t *data, size_t byteLength,
                                       bool sourcePremultiplied,
                                       bool destinationPremultiplied,
                                       bool destinationDisplayP3) {
  for (size_t i = 0; i + 3 < byteLength; i += 4) {
    const uint32_t alpha = data[i + 3];
    float channels[3];
    for (size_t channel = 0; channel < 3; channel++) {
      uint32_t value = data[i + channel];
      if (sourcePremultiplied) {
        if (alpha == 0) {
          value = 0;
        } else {
          const uint32_t straight = (value * 255 + (alpha >> 1)) / alpha;
          value = straight > 255 ? 255 : straight;
        }
      }
      channels[channel] = static_cast<float>(value) / 255.f;
    }
    if (destinationDisplayP3) {
      convertSrgbToDisplayP3(channels[0], channels[1], channels[2]);
    }
    for (size_t channel = 0; channel < 3; channel++) {
      uint32_t value = encodeChannel(channels[channel]);
      if (destinationPremultiplied) {
        value = (value * alpha + 127) / 255;
      }
      data[i + channel] = static_cast<uint8_t>(value);
    }
  }
}

class ImageBitmap : public NativeObject<ImageBitmap> {
public:
  static constexpr const char *CLASS_NAME = "ImageBitmap";

  explicit ImageBitmap(ImageData &imageData)
      : NativeObject(CLASS_NAME), _imageData(imageData) {}

  size_t getWidth() { return _imageData.width; }

  size_t getHeight() { return _imageData.height; }

  void *getData() { return _imageData.data.data(); }

  size_t getSize() { return _imageData.data.size(); }

  // Whether the stored pixels are premultiplied by alpha. Used by
  // copyExternalImageToTexture to decide whether a conversion to the
  // destination's premultipliedAlpha representation is needed.
  bool getPremultiplied() { return _imageData.premultiplied; }

  void close() {
    _imageData.data.clear();
    _imageData.data.shrink_to_fit();
    _imageData.width = 0;
    _imageData.height = 0;
  }

  static void definePrototype(jsi::Runtime &runtime, jsi::Object &prototype) {
    installGetter(runtime, prototype, "width", &ImageBitmap::getWidth);
    installGetter(runtime, prototype, "height", &ImageBitmap::getHeight);
    installMethod(runtime, prototype, "close", &ImageBitmap::close);
  }

  size_t getMemoryPressure() override { return getSize(); }

private:
  ImageData _imageData;
};

} // namespace rnwgpu
