#pragma once

#include <memory>

#include "JSIConverter.h"

#include "webgpu/webgpu_cpp.h"

namespace rnwgpu {

struct GPUExtent3D {
  double width;
  double height = 1;
  double depthOrArrayLayers = 1;
};

template <> struct JSIConverter<std::shared_ptr<GPUExtent3D>> {
  static std::shared_ptr<GPUExtent3D>
  fromJSI(jsi::Runtime &runtime, const jsi::Value &arg, bool outOfBounds) {
    auto result = std::make_unique<GPUExtent3D>();
    if (!outOfBounds && arg.isObject()) {
      if (arg.getObject(runtime).isArray(runtime)) {
        auto array = arg.getObject(runtime).asArray(runtime);
        auto size = array.size(runtime);
        if (size < 1 || size > 3) {
          throw RangeTypeError(
              "A GPUExtent3D sequence must have 1, 2 or 3 elements.");
        }
        result->width = array.getValueAtIndex(runtime, 0).asNumber();
        if (size > 1) {
          result->height = array.getValueAtIndex(runtime, 1).asNumber();
        }
        if (size > 2) {
          result->depthOrArrayLayers =
              array.getValueAtIndex(runtime, 2).asNumber();
        }
      } else {
        auto object = arg.getObject(runtime);
        result->width =
            getRequiredProperty(runtime, object, "GPUExtent3DDict", "width")
                .asNumber();
        if (object.hasProperty(runtime, "height")) {
          result->height = object.getProperty(runtime, "height").asNumber();
        }
        if (object.hasProperty(runtime, "depthOrArrayLayers")) {
          result->depthOrArrayLayers =
              object.getProperty(runtime, "depthOrArrayLayers").asNumber();
        }
      }
    } else {
      throwNotADictionary("GPUExtent3D");
    }
    return result;
  }
  static jsi::Value toJSI(jsi::Runtime &runtime,
                          std::shared_ptr<GPUExtent3D> arg) {
    // No conversions here
    return jsi::Value::null();
  }
};

} // namespace rnwgpu
