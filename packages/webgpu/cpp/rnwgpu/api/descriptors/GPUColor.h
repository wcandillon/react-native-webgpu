#pragma once

#include <memory>

#include "webgpu/webgpu_cpp.h"

#include "JSIConverter.h"
#include "WGPULogger.h"

namespace jsi = facebook::jsi;

namespace rnwgpu {

struct GPUColor {
  double r; // number
  double g; // number
  double b; // number
  double a; // number
};

} // namespace rnwgpu

namespace rnwgpu {

template <> struct JSIConverter<std::shared_ptr<rnwgpu::GPUColor>> {
  static std::shared_ptr<rnwgpu::GPUColor>
  fromJSI(jsi::Runtime &runtime, const jsi::Value &arg, bool outOfBounds) {
    auto result = std::make_unique<rnwgpu::GPUColor>();
    if (!outOfBounds && arg.isObject()) {
      auto value = arg.getObject(runtime);
      if (value.isArray(runtime)) {
        auto array = value.getArray(runtime);
        if (array.size(runtime) != 4) {
          throw RangeTypeError("A GPUColor sequence must have 4 elements.");
        }
        result->r = array.getValueAtIndex(runtime, 0).asNumber();
        result->g = array.getValueAtIndex(runtime, 1).asNumber();
        result->b = array.getValueAtIndex(runtime, 2).asNumber();
        result->a = array.getValueAtIndex(runtime, 3).asNumber();
      } else {
        result->r =
            getRequiredProperty(runtime, value, "GPUColorDict", "r").asNumber();
        result->g =
            getRequiredProperty(runtime, value, "GPUColorDict", "g").asNumber();
        result->b =
            getRequiredProperty(runtime, value, "GPUColorDict", "b").asNumber();
        result->a =
            getRequiredProperty(runtime, value, "GPUColorDict", "a").asNumber();
      }
    } else {
      throwNotADictionary("GPUColor");
    }

    return result;
  }
  static jsi::Value toJSI(jsi::Runtime &runtime,
                          std::shared_ptr<rnwgpu::GPUColor> arg) {
    throw std::runtime_error("Invalid GPUColor::toJSI()");
  }
};

} // namespace rnwgpu
