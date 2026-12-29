#pragma once

#include <memory>
#include <variant>

#include "webgpu/webgpu_cpp.h"

#include "GPUBufferBinding.h"
#include "GPUExternalTexture.h"
#include "GPUSampler.h"
#include "GPUTextureView.h"
#include "GPUTextureViewSource.h"
#include "JSIConverter.h"
#include "WGPULogger.h"

namespace jsi = facebook::jsi;

namespace rnwgpu {

struct GPUBindGroupEntry {
  double binding;
  std::shared_ptr<GPUSampler> sampler = nullptr;
  std::shared_ptr<GPUTextureView> textureView = nullptr;
  std::shared_ptr<GPUBufferBinding> buffer = nullptr;
  std::shared_ptr<GPUExternalTexture> externalTexture = nullptr;
};

} // namespace rnwgpu

namespace rnwgpu {

template <> struct JSIConverter<std::shared_ptr<rnwgpu::GPUBindGroupEntry>> {
  static std::shared_ptr<rnwgpu::GPUBindGroupEntry>
  fromJSI(jsi::Runtime &runtime, const jsi::Value &arg, bool outOfBounds) {
    auto result = std::make_unique<rnwgpu::GPUBindGroupEntry>();
    if (!outOfBounds && arg.isObject()) {
      auto value = arg.getObject(runtime);
      result->binding =
          getRequiredProperty(runtime, value, "GPUBindGroupEntry", "binding")
              .asNumber();
      {
        auto prop = getRequiredProperty(runtime, value, "GPUBindGroupEntry",
                                        "resource");
        if (prop.isObject()) {
          auto obj = prop.getObject(runtime);
          if (obj.hasNativeState<rnwgpu::GPUSampler>(runtime)) {
            result->sampler = obj.getNativeState<rnwgpu::GPUSampler>(runtime);
          } else if (obj.hasNativeState<rnwgpu::GPUTextureView>(runtime)) {
            result->textureView =
                obj.getNativeState<rnwgpu::GPUTextureView>(runtime);
          } else if (obj.hasNativeState<rnwgpu::GPUTexture>(runtime)) {
            // A texture stands for its default view.
            result->textureView = textureViewFromJSI(runtime, prop);
          } else if (obj.hasNativeState<rnwgpu::GPUExternalTexture>(runtime)) {
            result->externalTexture =
                obj.getNativeState<rnwgpu::GPUExternalTexture>(runtime);
          } else if (obj.hasNativeState<rnwgpu::GPUBuffer>(runtime)) {
            // Support passing GPUBuffer directly as resource (auto-wrap in
            // GPUBufferBinding)
            auto binding = std::make_shared<rnwgpu::GPUBufferBinding>();
            binding->buffer = obj.getNativeState<rnwgpu::GPUBuffer>(runtime);
            result->buffer = binding;
          } else {
            result->buffer = JSIConverter<
                std::shared_ptr<rnwgpu::GPUBufferBinding>>::fromJSI(runtime,
                                                                    prop,
                                                                    false);
          }
        } else {
          throwNotADictionary("GPUBindingResource");
        }
        // result->resource = JSIConverter<std::variant<
        //     std::shared_ptr<GPUSampler>, std::shared_ptr<GPUTextureView>,
        //     std::shared_ptr<GPUBufferBinding>,
        //     std::shared_ptr<GPUExternalTexture>>>::fromJSI(runtime, prop,
        //                                                    false);
      }
    } else {
      throwNotADictionary("GPUBindGroupEntry");
    }

    return result;
  }
  static jsi::Value toJSI(jsi::Runtime &runtime,
                          std::shared_ptr<rnwgpu::GPUBindGroupEntry> arg) {
    throw std::runtime_error("Invalid GPUBindGroupEntry::toJSI()");
  }
};

} // namespace rnwgpu
