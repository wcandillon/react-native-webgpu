#pragma once

#include <memory>
#include <string>

#include "webgpu/webgpu_cpp.h"

#include "JSIConverter.h"
#include "WGPULogger.h"

namespace jsi = facebook::jsi;

namespace rnwgpu {

struct GPUQuerySetDescriptor {
  wgpu::QueryType type;             // GPUQueryType
  double count;                     // GPUSize32
  std::optional<std::string> label; // string
};

} // namespace rnwgpu

namespace rnwgpu {

template <>
struct JSIConverter<std::shared_ptr<rnwgpu::GPUQuerySetDescriptor>> {
  static std::shared_ptr<rnwgpu::GPUQuerySetDescriptor>
  fromJSI(jsi::Runtime &runtime, const jsi::Value &arg, bool outOfBounds) {
    auto result = std::make_unique<rnwgpu::GPUQuerySetDescriptor>();
    if (!outOfBounds && arg.isObject()) {
      auto value = arg.getObject(runtime);
      {
        auto prop = getRequiredProperty(runtime, value, "GPUQuerySetDescriptor",
                                        "type");
        result->type =
            JSIConverter<wgpu::QueryType>::fromJSI(runtime, prop, false);
      }
      {
        auto prop = getRequiredProperty(runtime, value, "GPUQuerySetDescriptor",
                                        "count");
        result->count = JSIConverter<double>::fromJSI(runtime, prop, false);
      }
      if (value.hasProperty(runtime, "label")) {
        auto prop = value.getProperty(runtime, "label");
        result->label = JSIConverter<std::optional<std::string>>::fromJSI(
            runtime, prop, false);
      }
    } else {
      throwNotADictionary("GPUQuerySetDescriptor");
    }

    return result;
  }
  static jsi::Value toJSI(jsi::Runtime &runtime,
                          std::shared_ptr<rnwgpu::GPUQuerySetDescriptor> arg) {
    throw std::runtime_error("Invalid GPUQuerySetDescriptor::toJSI()");
  }
};

} // namespace rnwgpu