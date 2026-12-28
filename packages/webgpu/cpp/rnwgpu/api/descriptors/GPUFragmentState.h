#pragma once

#include <map>
#include <memory>
#include <string>
#include <variant>
#include <vector>

#include "webgpu/webgpu_cpp.h"

#include "JSIConverter.h"
#include "WGPULogger.h"

#include "GPUColorTargetState.h"
#include "GPUShaderModule.h"

namespace jsi = facebook::jsi;

namespace rnwgpu {

struct GPUFragmentState {
  std::vector<
      std::variant<std::nullptr_t, std::shared_ptr<GPUColorTargetState>>>
      targets; // Iterable<GPUColorTargetState | null>
  std::shared_ptr<GPUShaderModule> module; // GPUShaderModule
  std::optional<std::string> entryPoint;   // string
  std::optional<std::map<std::string, double>>
      constants; // Record< string, GPUPipelineConstantValue >
};

} // namespace rnwgpu

namespace rnwgpu {

template <> struct JSIConverter<std::shared_ptr<rnwgpu::GPUFragmentState>> {
  static std::shared_ptr<rnwgpu::GPUFragmentState>
  fromJSI(jsi::Runtime &runtime, const jsi::Value &arg, bool outOfBounds) {
    auto result = std::make_unique<rnwgpu::GPUFragmentState>();
    if (!outOfBounds && arg.isObject()) {
      auto value = arg.getObject(runtime);
      {
        auto prop =
            getRequiredProperty(runtime, value, "GPUFragmentState", "targets");
        result->targets = JSIConverter<std::vector<std::variant<
            std::nullptr_t, std::shared_ptr<GPUColorTargetState>>>>::
            fromJSI(runtime, prop, false);
      }
      {
        auto prop =
            getRequiredProperty(runtime, value, "GPUFragmentState", "module");
        result->module =
            JSIConverter<std::shared_ptr<GPUShaderModule>>::fromJSI(
                runtime, prop, false);
      }
      if (value.hasProperty(runtime, "entryPoint")) {
        auto prop = value.getProperty(runtime, "entryPoint");
        result->entryPoint = JSIConverter<std::optional<std::string>>::fromJSI(
            runtime, prop, false);
      }
      if (value.hasProperty(runtime, "constants")) {
        auto prop = value.getProperty(runtime, "constants");
        result->constants =
            JSIConverter<std::optional<std::map<std::string, double>>>::fromJSI(
                runtime, prop, false);
      }
    } else {
      throwNotADictionary("GPUFragmentState");
    }

    return result;
  }
  static jsi::Value toJSI(jsi::Runtime &runtime,
                          std::shared_ptr<rnwgpu::GPUFragmentState> arg) {
    throw std::runtime_error("Invalid GPUFragmentState::toJSI()");
  }
};

} // namespace rnwgpu