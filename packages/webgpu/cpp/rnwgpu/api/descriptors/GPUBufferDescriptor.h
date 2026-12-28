#pragma once

#include <memory>
#include <string>

#include "webgpu/webgpu_cpp.h"

#include "JSIConverter.h"
#include "WGPULogger.h"

namespace jsi = facebook::jsi;

namespace rnwgpu {

struct GPUBufferDescriptor {
  double size;                          // GPUSize64
  double usage;                         // GPUBufferUsageFlags
  std::optional<bool> mappedAtCreation; // boolean
  std::optional<std::string> label;     // string
};

} // namespace rnwgpu

namespace rnwgpu {

template <> struct JSIConverter<std::shared_ptr<rnwgpu::GPUBufferDescriptor>> {
  static std::shared_ptr<rnwgpu::GPUBufferDescriptor>
  fromJSI(jsi::Runtime &runtime, const jsi::Value &arg, bool outOfBounds) {
    auto result = std::make_unique<rnwgpu::GPUBufferDescriptor>();
    if (!outOfBounds && arg.isObject()) {
      auto value = arg.getObject(runtime);
      {
        auto prop =
            getRequiredProperty(runtime, value, "GPUBufferDescriptor", "size");
        result->size = JSIConverter<double>::fromJSI(runtime, prop, false);
      }
      {
        auto prop =
            getRequiredProperty(runtime, value, "GPUBufferDescriptor", "usage");
        result->usage = JSIConverter<double>::fromJSI(runtime, prop, false);
      }
      if (value.hasProperty(runtime, "mappedAtCreation")) {
        auto prop = value.getProperty(runtime, "mappedAtCreation");
        result->mappedAtCreation =
            JSIConverter<std::optional<bool>>::fromJSI(runtime, prop, false);
      }
      if (value.hasProperty(runtime, "label")) {
        auto prop = value.getProperty(runtime, "label");
        result->label = JSIConverter<std::optional<std::string>>::fromJSI(
            runtime, prop, false);
      }
    } else {
      throwNotADictionary("GPUBufferDescriptor");
    }

    return result;
  }
  static jsi::Value toJSI(jsi::Runtime &runtime,
                          std::shared_ptr<rnwgpu::GPUBufferDescriptor> arg) {
    throw std::runtime_error("Invalid GPUBufferDescriptor::toJSI()");
  }
};

} // namespace rnwgpu