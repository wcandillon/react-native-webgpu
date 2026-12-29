#pragma once

#include <memory>

#include "webgpu/webgpu_cpp.h"

#include "JSIConverter.h"
#include "WGPULogger.h"

namespace jsi = facebook::jsi;

namespace rnwgpu {

struct GPUVertexAttribute {
  wgpu::VertexFormat format; // GPUVertexFormat
  double offset;             // GPUSize64
  double shaderLocation;     // GPUIndex32
};

} // namespace rnwgpu

namespace rnwgpu {

template <> struct JSIConverter<std::shared_ptr<rnwgpu::GPUVertexAttribute>> {
  static std::shared_ptr<rnwgpu::GPUVertexAttribute>
  fromJSI(jsi::Runtime &runtime, const jsi::Value &arg, bool outOfBounds) {
    auto result = std::make_unique<rnwgpu::GPUVertexAttribute>();
    if (!outOfBounds && arg.isObject()) {
      auto value = arg.getObject(runtime);
      {
        auto prop =
            getRequiredProperty(runtime, value, "GPUVertexAttribute", "format");
        result->format =
            JSIConverter<wgpu::VertexFormat>::fromJSI(runtime, prop, false);
      }
      {
        auto prop =
            getRequiredProperty(runtime, value, "GPUVertexAttribute", "offset");
        result->offset = JSIConverter<double>::fromJSI(runtime, prop, false);
      }
      {
        auto prop = getRequiredProperty(runtime, value, "GPUVertexAttribute",
                                        "shaderLocation");
        result->shaderLocation =
            JSIConverter<double>::fromJSI(runtime, prop, false);
      }
    } else {
      throwNotADictionary("GPUVertexAttribute");
    }

    return result;
  }
  static jsi::Value toJSI(jsi::Runtime &runtime,
                          std::shared_ptr<rnwgpu::GPUVertexAttribute> arg) {
    throw std::runtime_error("Invalid GPUVertexAttribute::toJSI()");
  }
};

} // namespace rnwgpu