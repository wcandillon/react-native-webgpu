#pragma once

#include <memory>

#include "webgpu/webgpu_cpp.h"

#include "JSIConverter.h"
#include "WGPULogger.h"

#include "GPUOrigin3D.h"
#include "GPUTexture.h"

namespace jsi = facebook::jsi;

namespace rnwgpu {

struct GPUImageCopyTexture {
  std::shared_ptr<GPUTexture> texture;                // GPUTexture
  std::optional<double> mipLevel;                     // GPUIntegerCoordinate
  std::optional<std::shared_ptr<GPUOrigin3D>> origin; // GPUOrigin3D
  std::optional<wgpu::TextureAspect> aspect;          // GPUTextureAspect
};

} // namespace rnwgpu

namespace rnwgpu {

template <> struct JSIConverter<std::shared_ptr<rnwgpu::GPUImageCopyTexture>> {
  static std::shared_ptr<rnwgpu::GPUImageCopyTexture>
  fromJSI(jsi::Runtime &runtime, const jsi::Value &arg, bool outOfBounds) {
    auto result = std::make_unique<rnwgpu::GPUImageCopyTexture>();
    if (!outOfBounds && arg.isObject()) {
      auto value = arg.getObject(runtime);
      {
        auto prop = getRequiredProperty(runtime, value,
                                        "GPUTexelCopyTextureInfo", "texture");
        result->texture = JSIConverter<std::shared_ptr<GPUTexture>>::fromJSI(
            runtime, prop, false);
      }
      if (value.hasProperty(runtime, "mipLevel")) {
        auto prop = value.getProperty(runtime, "mipLevel");
        result->mipLevel =
            JSIConverter<std::optional<double>>::fromJSI(runtime, prop, false);
      }
      if (value.hasProperty(runtime, "origin")) {
        auto prop = value.getProperty(runtime, "origin");
        result->origin =
            JSIConverter<std::optional<std::shared_ptr<GPUOrigin3D>>>::fromJSI(
                runtime, prop, false);
      }
      if (value.hasProperty(runtime, "aspect")) {
        auto prop = value.getProperty(runtime, "aspect");
        result->aspect =
            JSIConverter<std::optional<wgpu::TextureAspect>>::fromJSI(
                runtime, prop, false);
      }
    } else {
      throwNotADictionary("GPUTexelCopyTextureInfo");
    }

    return result;
  }
  static jsi::Value toJSI(jsi::Runtime &runtime,
                          std::shared_ptr<rnwgpu::GPUImageCopyTexture> arg) {
    throw std::runtime_error("Invalid GPUImageCopyTexture::toJSI()");
  }
};

} // namespace rnwgpu