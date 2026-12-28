#pragma once

#include <memory>
#include <vector>

#ifdef __APPLE__
#include <TargetConditionals.h>
#endif

#include "webgpu/webgpu_cpp.h"

#include "CanvasColorSpace.h"
#include "JSIConverter.h"

#include "GPUDevice.h"

namespace jsi = facebook::jsi;

namespace rnwgpu {

struct GPUCanvasConfiguration {
  std::shared_ptr<GPUDevice> device; // GPUDevice
  wgpu::TextureFormat format;        // GPUTextureFormat
  std::optional<double> usage;       // GPUTextureUsageFlags
  std::optional<std::vector<wgpu::TextureFormat>>
      viewFormats; // Iterable<GPUTextureFormat>
  wgpu::CompositeAlphaMode alphaMode = wgpu::CompositeAlphaMode::Opaque;
  CanvasColorSpace colorSpace = CanvasColorSpace::SRGB;
  CanvasToneMappingMode toneMappingMode = CanvasToneMappingMode::Standard;
};

} // namespace rnwgpu

namespace rnwgpu {

template <>
struct JSIConverter<std::shared_ptr<rnwgpu::GPUCanvasConfiguration>> {
  static std::shared_ptr<rnwgpu::GPUCanvasConfiguration>
  fromJSI(jsi::Runtime &runtime, const jsi::Value &arg, bool outOfBounds) {
    auto result = std::make_unique<rnwgpu::GPUCanvasConfiguration>();
    if (!outOfBounds && arg.isObject()) {
      auto value = arg.getObject(runtime);
      {
        auto prop = getRequiredProperty(runtime, value,
                                        "GPUCanvasConfiguration", "device");
        result->device = JSIConverter<std::shared_ptr<GPUDevice>>::fromJSI(
            runtime, prop, false);
      }
      {
        auto prop = getRequiredProperty(runtime, value,
                                        "GPUCanvasConfiguration", "format");
        result->format =
            JSIConverter<wgpu::TextureFormat>::fromJSI(runtime, prop, false);
      }
      if (value.hasProperty(runtime, "usage")) {
        auto prop = value.getProperty(runtime, "usage");
        result->usage =
            JSIConverter<std::optional<double>>::fromJSI(runtime, prop, false);
      }
      if (value.hasProperty(runtime, "viewFormats")) {
        auto prop = value.getProperty(runtime, "viewFormats");
        result->viewFormats = JSIConverter<
            std::optional<std::vector<wgpu::TextureFormat>>>::fromJSI(runtime,
                                                                      prop,
                                                                      false);
      }
      if (value.hasProperty(runtime, "alphaMode")) {
        auto prop = value.getProperty(runtime, "alphaMode")
                        .asString(runtime)
                        .utf8(runtime);
        if (prop == "premultiplied") {
          result->alphaMode = wgpu::CompositeAlphaMode::Premultiplied;
        }
      }
      if (value.hasProperty(runtime, "colorSpace")) {
        auto prop = value.getProperty(runtime, "colorSpace");
        if (!prop.isUndefined()) {
          auto name = prop.asString(runtime).utf8(runtime);
          if (name == "display-p3") {
            result->colorSpace = CanvasColorSpace::DisplayP3;
          } else if (name != "srgb") {
            throw jsi::JSError(
                runtime, "Failed to execute 'configure' on 'GPUCanvasContext': "
                         "The provided value '" +
                             name +
                             "' is not a valid enum value of type "
                             "PredefinedColorSpace.");
          }
        }
      }
      if (value.hasProperty(runtime, "toneMapping")) {
        auto prop = value.getProperty(runtime, "toneMapping");
        if (prop.isObject()) {
          auto toneMapping = prop.getObject(runtime);
          if (toneMapping.hasProperty(runtime, "mode")) {
            auto mode = toneMapping.getProperty(runtime, "mode");
            if (!mode.isUndefined()) {
              auto name = mode.asString(runtime).utf8(runtime);
              if (name == "extended") {
                result->toneMappingMode = CanvasToneMappingMode::Extended;
              } else if (name != "standard") {
                throw jsi::JSError(
                    runtime,
                    "Failed to execute 'configure' on 'GPUCanvasContext': "
                    "The provided value '" +
                        name +
                        "' is not a valid enum value of type "
                        "GPUCanvasToneMappingMode.");
              }
            }
          }
        }
      }
    } else {
      throwNotADictionary("GPUCanvasConfiguration");
    }

    return result;
  }
  static jsi::Value toJSI(jsi::Runtime &runtime,
                          std::shared_ptr<rnwgpu::GPUCanvasConfiguration> arg) {
    jsi::Object result(runtime);
    result.setProperty(
        runtime, "device",
        JSIConverter<std::shared_ptr<GPUDevice>>::toJSI(runtime, arg->device));
    result.setProperty(
        runtime, "format",
        JSIConverter<wgpu::TextureFormat>::toJSI(runtime, arg->format));
    result.setProperty(runtime, "usage",
                       arg->usage.value_or(static_cast<double>(
                           wgpu::TextureUsage::RenderAttachment)));
    result.setProperty(runtime, "viewFormats",
                       JSIConverter<std::vector<wgpu::TextureFormat>>::toJSI(
                           runtime, arg->viewFormats.value_or(
                                        std::vector<wgpu::TextureFormat>())));
    result.setProperty(
        runtime, "colorSpace",
        arg->colorSpace == CanvasColorSpace::DisplayP3 ? "display-p3" : "srgb");
#if defined(__APPLE__) && !TARGET_OS_TV
    // Left out where it is ignored: that is how an app detects the support.
    jsi::Object toneMapping(runtime);
    toneMapping.setProperty(
        runtime, "mode",
        arg->toneMappingMode == CanvasToneMappingMode::Extended ? "extended"
                                                                : "standard");
    result.setProperty(runtime, "toneMapping", toneMapping);
#endif
    result.setProperty(runtime, "alphaMode",
                       arg->alphaMode == wgpu::CompositeAlphaMode::Premultiplied
                           ? "premultiplied"
                           : "opaque");
    return result;
  }
};

} // namespace rnwgpu
