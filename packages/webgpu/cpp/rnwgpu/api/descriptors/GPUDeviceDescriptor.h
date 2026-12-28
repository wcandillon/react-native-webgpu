#pragma once

#include <map>
#include <memory>
#include <stdexcept>
#include <string>
#include <vector>

#include "webgpu/webgpu_cpp.h"

#include "JSIConverter.h"
#include "WGPULogger.h"

#include "GPUDawnTogglesDescriptor.h"
#include "GPUQueueDescriptor.h"

namespace jsi = facebook::jsi;

namespace rnwgpu {

struct GPUDeviceDescriptor {
  std::optional<std::vector<wgpu::FeatureName>>
      requiredFeatures; // Iterable<GPUFeatureName>
  std::optional<std::map<std::string, std::optional<double>>>
      requiredLimits; // Record< string, GPUSize64 | undefined >
  std::optional<std::shared_ptr<GPUQueueDescriptor>>
      defaultQueue;                 // GPUQueueDescriptor
  std::optional<std::string> label; // string
  // Non-standard Dawn-only device toggles, chained onto the wgpu::Device
  // descriptor in GPUAdapter::requestDevice.
  std::optional<std::shared_ptr<GPUDawnTogglesDescriptor>> dawnToggles;
  // Non-standard RN extension. Dawn's ImplicitDeviceSynchronization feature is
  // requested by default so a single device can be used from several runtimes
  // (JS thread + worklet runtimes). Set to false to opt out and get an
  // unsynchronized (single-thread only) device.
  std::optional<bool> implicitDeviceSynchronization;
};

} // namespace rnwgpu

namespace rnwgpu {

// We add this extra convertor because we found so library that are sending
// invalid feature elements
template <> struct JSIConverter<std::vector<wgpu::FeatureName>> {

  static std::vector<wgpu::FeatureName>
  fromJSI(jsi::Runtime &runtime, const jsi::Value &arg, bool outOfBounds) {
    jsi::Array array = arg.asObject(runtime).asArray(runtime);
    size_t length = array.size(runtime);

    std::vector<wgpu::FeatureName> vector;
    vector.reserve(length);
    for (size_t i = 0; i < length; ++i) {
      jsi::Value elementValue = array.getValueAtIndex(runtime, i);
      if (!elementValue.isString()) {
        continue;
      }
      auto str = elementValue.asString(runtime).utf8(runtime);
      // The umbrella feature of earlier versions. Native frame import is on
      // by default now and the name is gone; say so rather than reject it as
      // an unknown feature.
      if (str == "rnwebgpu/native-texture") {
        throw std::runtime_error(
            "requestDevice: the 'rnwebgpu/native-texture' feature has been "
            "removed. Native frame import is enabled by default whenever the "
            "adapter supports it; drop the name from requiredFeatures.");
      }
      vector.emplace_back(JSIConverter<wgpu::FeatureName>::fromJSI(
          runtime, elementValue, outOfBounds));
    }
    return vector;
  }
  static jsi::Value toJSI(jsi::Runtime &runtime,
                          std::shared_ptr<rnwgpu::GPUDeviceDescriptor> arg) {
    throw std::runtime_error(
        "Invalid JSIConverter<std::vector<wgpu::FeatureName>>::toJSI()");
  }
};

template <> struct JSIConverter<std::shared_ptr<rnwgpu::GPUDeviceDescriptor>> {
  static std::shared_ptr<rnwgpu::GPUDeviceDescriptor>
  fromJSI(jsi::Runtime &runtime, const jsi::Value &arg, bool outOfBounds) {
    auto result = std::make_unique<rnwgpu::GPUDeviceDescriptor>();
    if (!outOfBounds && arg.isObject()) {
      auto value = arg.getObject(runtime);
      if (value.hasProperty(runtime, "requiredFeatures")) {
        auto prop = value.getProperty(runtime, "requiredFeatures");
        result->requiredFeatures = JSIConverter<
            std::optional<std::vector<wgpu::FeatureName>>>::fromJSI(runtime,
                                                                    prop,
                                                                    false);
      }
      if (value.hasProperty(runtime, "requiredLimits")) {
        auto prop = value.getProperty(runtime, "requiredLimits");
        result->requiredLimits = JSIConverter<std::optional<
            std::map<std::string, std::optional<double>>>>::fromJSI(runtime,
                                                                    prop,
                                                                    false);
      }
      if (value.hasProperty(runtime, "defaultQueue")) {
        auto prop = value.getProperty(runtime, "defaultQueue");
        result->defaultQueue =
            JSIConverter<std::optional<std::shared_ptr<GPUQueueDescriptor>>>::
                fromJSI(runtime, prop, false);
      }
      if (value.hasProperty(runtime, "label")) {
        auto prop = value.getProperty(runtime, "label");
        result->label = JSIConverter<std::optional<std::string>>::fromJSI(
            runtime, prop, false);
      }
      if (value.hasProperty(runtime, "dawnToggles")) {
        auto prop = value.getProperty(runtime, "dawnToggles");
        result->dawnToggles = JSIConverter<std::optional<
            std::shared_ptr<GPUDawnTogglesDescriptor>>>::fromJSI(runtime, prop,
                                                                 false);
      }
      if (value.hasProperty(runtime, "implicitDeviceSynchronization")) {
        auto prop = value.getProperty(runtime, "implicitDeviceSynchronization");
        result->implicitDeviceSynchronization =
            JSIConverter<std::optional<bool>>::fromJSI(runtime, prop, false);
      }
    }

    return result;
  }
  static jsi::Value toJSI(jsi::Runtime &runtime,
                          std::shared_ptr<rnwgpu::GPUDeviceDescriptor> arg) {
    throw std::runtime_error("Invalid GPUDeviceDescriptor::toJSI()");
  }
};

} // namespace rnwgpu
