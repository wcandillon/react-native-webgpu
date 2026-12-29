#include "GPUAdapter.h"

#include <algorithm>
#include <cstdio>
#include <cstring>
#include <memory>
#include <string>
#include <unordered_set>
#include <utility>
#include <vector>

#ifdef __APPLE__
#include <TargetConditionals.h>
#endif
#ifdef __ANDROID__
#include <android/log.h>
#endif

#include "Convertors.h"
#include "DawnBlobCache.h"

#include "GPUFeatures.h"
#include "JSIConverter.h"
#include "NativeFrameFeatures.h"
#include "WGPULogger.h"

namespace rnwgpu {

async::AsyncTaskHandle GPUAdapter::requestDevice(
    jsi::Runtime &runtime,
    std::optional<std::shared_ptr<GPUDeviceDescriptor>> descriptor) {
  // Native frame import (importSharedTextureMemory, importExternalTexture,
  // copyExternalImageToTexture with a NativeBuffer) needs no feature
  // request, like importExternalTexture on the web: the Dawn features behind
  // it are added to requiredFeatures here, each one when the adapter supports
  // it. Requesting a feature the adapter lacks would make RequestDevice fail,
  // so a fallback adapter (emulators, the web) still gets a device, without
  // the capability; the first import then reports what is missing.
  {
    auto native = nativeFrameImportFeatures();
    if (!native.empty()) {
      wgpu::SupportedFeatures supported;
      _instance.GetFeatures(&supported);
      std::unordered_set<wgpu::FeatureName> supportedSet(
          supported.features, supported.features + supported.featureCount);
      for (auto f : native) {
        if (supportedSet.count(f) == 0) {
          continue;
        }
        if (!descriptor.has_value()) {
          descriptor = std::make_shared<GPUDeviceDescriptor>();
        }
        auto &desc = descriptor.value();
        if (!desc->requiredFeatures.has_value()) {
          desc->requiredFeatures = std::vector<wgpu::FeatureName>{};
        }
        auto &features = desc->requiredFeatures.value();
        if (std::find(features.begin(), features.end(), f) == features.end()) {
          features.push_back(f);
        }
      }
    }
  }

  // Request Dawn's ImplicitDeviceSynchronization feature by default. Dawn's
  // native API is not thread-safe without it, and the react-native-wgpu model
  // is "create the device on the JS thread, render from a worklet runtime",
  // which uses one device from several threads. The feature wraps device and
  // child-object entry points in a per-device mutex (command *encoding* stays
  // unsynchronized: never share a GPUCommandEncoder across threads). Dawn
  // exposes the feature on every physical device, but keep the support check
  // so a hypothetical adapter without it still vends a device. Callers can opt
  // out with `implicitDeviceSynchronization: false` on the device descriptor
  // to skip the (small) per-call locking overhead when the device is only ever
  // used from a single thread.
  {
    const bool optedOut = descriptor.has_value() &&
                          descriptor.value()->implicitDeviceSynchronization ==
                              std::optional<bool>(false);
    if (!optedOut) {
      wgpu::SupportedFeatures supported;
      _instance.GetFeatures(&supported);
      const bool isSupported =
          std::find(supported.features,
                    supported.features + supported.featureCount,
                    wgpu::FeatureName::ImplicitDeviceSynchronization) !=
          supported.features + supported.featureCount;
      if (isSupported) {
        if (!descriptor.has_value()) {
          descriptor = std::make_shared<GPUDeviceDescriptor>();
        }
        auto &desc = descriptor.value();
        if (!desc->requiredFeatures.has_value()) {
          desc->requiredFeatures = std::vector<wgpu::FeatureName>{};
        }
        auto &features = desc->requiredFeatures.value();
        if (std::find(features.begin(), features.end(),
                      wgpu::FeatureName::ImplicitDeviceSynchronization) ==
            features.end()) {
          features.push_back(wgpu::FeatureName::ImplicitDeviceSynchronization);
        }
      }
    }
  }

  wgpu::DeviceDescriptor aDescriptor;
  Convertor conv;
  // A descriptor that does not convert rejects the promise (an unknown limit in
  // requiredLimits, say), below, where there is one.
  std::optional<NamedError> invalidDescriptor;
  try {
    if (!conv(aDescriptor, descriptor)) {
      invalidDescriptor =
          NamedError("TypeError", "Failed to convert GPUDeviceDescriptor");
    }
  } catch (const NamedError &error) {
    invalidDescriptor = error;
  } catch (const std::exception &error) {
    invalidDescriptor = NamedError(error.what());
  }
  // Dawn rejects these too, but does not tell them from the other failures.
  for (size_t i = 0; !invalidDescriptor && i < aDescriptor.requiredFeatureCount;
       ++i) {
    const auto feature = aDescriptor.requiredFeatures[i];
    if (!_instance.HasFeature(feature)) {
      std::string name;
      convertEnumToJSUnion(feature, &name);
      invalidDescriptor = NamedError(
          "TypeError", "requestDevice: the adapter does not support the \"" +
                           name + "\" feature");
    }
  }
  auto deviceLostBinding = std::make_shared<std::weak_ptr<GPUDevice>>();
  // Set device lost callback using new template API
  aDescriptor.SetDeviceLostCallback(
      wgpu::CallbackMode::AllowSpontaneous,
      [deviceLostBinding](const wgpu::Device & /*device*/,
                          wgpu::DeviceLostReason reason,
                          wgpu::StringView message) {
        const char *lostReason = "";
        switch (reason) {
        case wgpu::DeviceLostReason::Destroyed:
          lostReason = "Destroyed";
          break;
        case wgpu::DeviceLostReason::Unknown:
          lostReason = "Unknown";
          break;
        default:
          lostReason = "Unknown";
        }
        std::string msg =
            message.length ? std::string(message.data, message.length) : "";
        Logger::logToConsole("GPU Device Lost (%s): %s", lostReason,
                             msg.c_str());
        if (auto deviceHost = deviceLostBinding->lock()) {
          deviceHost->notifyDeviceLost(reason, std::move(msg));
        }
      });

  // Set uncaptured error callback using new template API
  // Note: This callback cannot capture variables, so we use a static registry
  // to look up the GPUDevice from the wgpu::Device handle.
  aDescriptor.SetUncapturedErrorCallback([](const wgpu::Device &device,
                                            wgpu::ErrorType type,
                                            wgpu::StringView message) {
    const char *errorType = "";
    switch (type) {
    case wgpu::ErrorType::Validation:
      errorType = "Validation";
      break;
    case wgpu::ErrorType::OutOfMemory:
      errorType = "Out of Memory";
      break;
    case wgpu::ErrorType::Internal:
      errorType = "Internal";
      break;
    case wgpu::ErrorType::Unknown:
      errorType = "Unknown";
      break;
    default:
      errorType = "Unknown";
    }
    std::string msg =
        message.length > 0 ? std::string(message.data, message.length) : "";
    std::string fullMessage =
        msg.length() > 0 ? std::string(errorType) + ": " + msg : "no message";
#ifdef __ANDROID__
    // stderr goes nowhere in an Android app; logcat is where the message can
    // be read (and where CI collects it).
    __android_log_print(ANDROID_LOG_ERROR, "WebGPU", "Uncaptured error: %s",
                        fullMessage.c_str());
#else
    fprintf(stderr, "%s\n", fullMessage.c_str());
#endif

    // Look up the GPUDevice from the registry and notify it
    if (auto gpuDevice = GPUDevice::lookupDevice(device.Get())) {
      gpuDevice->notifyUncapturedError(type, std::move(msg));
    }
  });
  std::string label =
      descriptor.has_value() ? descriptor.value()->label.value_or("") : "";

  auto creationRuntime = &_async->runtime();
  // Post to the CALLING runtime's context so the promise settles on the
  // thread that requested it (see GPUBuffer::mapAsync). The GPUDevice is also
  // bound to this context, honoring the contract that a device belongs to the
  // runtime that requested it.
  auto context =
      async::RuntimeContext::getOrCreate(runtime, _async->instance());
  if (invalidDescriptor) {
    return context->postTask(
        [&invalidDescriptor](
            const async::AsyncTaskHandle::ResolveFunction & /*resolve*/,
            const async::AsyncTaskHandle::RejectFunction &reject)
            -> std::optional<wgpu::Future> {
          reject(*invalidDescriptor);
          return std::nullopt;
        });
  }
  return context->postTask(
      [this, aDescriptor, descriptor, label = std::move(label),
       deviceLostBinding, context,
       creationRuntime](const async::AsyncTaskHandle::ResolveFunction &resolve,
                        const async::AsyncTaskHandle::RejectFunction &reject) {
        // Build a local mutable copy so we can chain Dawn's device toggles.
        // The toggle name strings are owned by `descriptor` (captured above),
        // and the const char* / DawnTogglesDescriptor locals live for the
        // whole synchronous RequestDevice call below, which is when Dawn reads
        // the chained struct.
        wgpu::DeviceDescriptor deviceDesc = aDescriptor;
        wgpu::DawnTogglesDescriptor toggles{};
        std::vector<const char *> enabledToggles;
        std::vector<const char *> disabledToggles;
        if (descriptor.has_value() && descriptor.value()->dawnToggles) {
          const auto &dawnToggles = descriptor.value()->dawnToggles.value();
          if (dawnToggles->enabledToggles) {
            for (const auto &t : dawnToggles->enabledToggles.value()) {
              enabledToggles.push_back(t.c_str());
            }
          }
          if (dawnToggles->disabledToggles) {
            for (const auto &t : dawnToggles->disabledToggles.value()) {
              disabledToggles.push_back(t.c_str());
            }
          }
        }
// TODO: in the latest version of Dawn, this won't be needed
// (https://issues.chromium.org/issues/42241591)
#if defined(TARGET_OS_SIMULATOR) && TARGET_OS_SIMULATOR
        // The iOS Simulator only advertises MTLFeatureSet_iOS_GPUFamily2, so
        // Dawn turns on toggles that reject core WebGPU features. The
        // simulator forwards Metal calls to the host GPU, which supports
        // them, so force these toggles off unless the caller enables them
        // through dawnToggles. Device builds are unaffected: WebGPU-capable
        // iPhones and iPads are all GPUFamily3+. These are device-stage
        // toggles, so they must be chained here rather than on the instance
        // descriptor (instance-stage toggle parsing silently drops them).
        //
        // - disable_base_instance, disable_base_vertex: Dawn rejects every
        //   draw with a non-zero firstInstance or baseVertex.
        //   TODO: newer Dawn no longer needs these two
        //   (https://issues.chromium.org/issues/42241591).
        // - metal_disable_sampler_compare: Dawn rejects any sampler with a
        //   compare function, and the error loses the device. Upstream has
        //   no fix for this one, so keep it when updating Dawn. Apple does
        //   not document compare functions on the Simulator: this relies on
        //   the host GPU and was checked on an iPhone 11 Simulator (iOS 17,
        //   Xcode 26.6). If shadows look wrong on the Simulator only, look
        //   here first.
        static const char *const kSimulatorDisabledToggles[] = {
            "disable_base_instance", "disable_base_vertex",
            "metal_disable_sampler_compare"};
        for (const char *name : kSimulatorDisabledToggles) {
          const bool explicitlyEnabled = std::any_of(
              enabledToggles.begin(), enabledToggles.end(),
              [name](const char *t) { return std::strcmp(t, name) == 0; });
          if (!explicitlyEnabled) {
            disabledToggles.push_back(name);
          }
        }
#endif
#if defined(__ANDROID__)
        // Dawn checks the memory a VkImage needs for an imported
        // AHardwareBuffer against the allocation size the driver reports for
        // the buffer, and some drivers report it wrong: Dawn itself skips the
        // check on Samsung, Qualcomm and Huawei drivers
        // (https://crbug.com/333424893). The emulator (gfxstream) reports 0
        // for the buffers HWUI draws into, which rejects every view snapshot
        // and SurfaceControl import there, so skip it on all of Android unless
        // the caller disables the toggle. Dawn drops unknown toggle names, so a
        // build without this toggle is unaffected.
        //
        // One VkPipelineCache per device, as Chrome configures Dawn on every
        // Vulkan device. Without it Dawn creates a VkPipelineCache for each
        // pipeline it compiles, serializes it (for a blob cache these devices
        // do not have) and destroys it, on each of its worker threads at
        // once: that destructor is where the Imagination PowerVR driver
        // (MediaTek mt6855) segfaults while Skia Graphite compiles its
        // pipelines (wcandillon/react-native-skia#4340). With one cache the
        // only vkDestroyPipelineCache runs at device teardown, and pipelines
        // that share binaries compile faster. Dawn writes that cache to the
        // blob cache only when told the device is idle, which GPUDevice does
        // (see GPUDevice::flushPipelineCache).
        static const char *const kAndroidEnabledToggles[] = {
            "ignore_imported_ahardwarebuffer_vulkan_image_size",
            "vulkan_monolithic_pipeline_cache"};
        for (const char *name : kAndroidEnabledToggles) {
          const auto named = [name](const char *t) {
            return std::strcmp(t, name) == 0;
          };
          const bool explicitlyDisabled = std::any_of(
              disabledToggles.begin(), disabledToggles.end(), named);
          const bool alreadyEnabled =
              std::any_of(enabledToggles.begin(), enabledToggles.end(), named);
          if (!explicitlyDisabled && !alreadyEnabled) {
            enabledToggles.push_back(name);
          }
        }
#endif
#if defined(__APPLE__)
        // iOS refuses GPU work from an app in the background, and Dawn loses
        // the device over a refused command buffer. With this toggle Dawn
        // holds the commits while the app is in the background, from
        // UIApplication's own notifications, and commits them when it comes
        // back: nothing is lost, nothing is refused, and a promise on the
        // held work settles once the app is back (the same toggle Skia
        // requests on the device it shares, see react-native-skia's
        // DawnUtils::requestDevice). Dawn applies it on iOS and tvOS only, and
        // a Dawn without it (Dawn binaries releases before 157.1.0) drops
        // the name. The caller opts out through disabledToggles.
        {
          static const char *const kName =
              "metal_suspend_submissions_in_background";
          const auto named = [](const char *t) {
            return std::strcmp(t, kName) == 0;
          };
          const bool explicitlyDisabled = std::any_of(
              disabledToggles.begin(), disabledToggles.end(), named);
          const bool alreadyEnabled =
              std::any_of(enabledToggles.begin(), enabledToggles.end(), named);
          if (!explicitlyDisabled && !alreadyEnabled) {
            enabledToggles.push_back(kName);
          }
        }
#endif
        if (!enabledToggles.empty() || !disabledToggles.empty()) {
          toggles.enabledToggleCount = enabledToggles.size();
          toggles.enabledToggles = enabledToggles.data();
          toggles.disabledToggleCount = disabledToggles.size();
          toggles.disabledToggles = disabledToggles.data();
          deviceDesc.nextInChain = &toggles;
        }
        // Compiled pipelines are kept on disk across launches (see
        // DawnBlobCache). Chained in front of the toggles, and alive for the
        // synchronous RequestDevice call below, like them.
        WGPUDawnCacheDeviceDescriptor blobCache =
            WGPU_DAWN_CACHE_DEVICE_DESCRIPTOR_INIT;
        DawnBlobCache::chain(deviceDesc, blobCache);
        return _instance.RequestDevice(
            &deviceDesc, wgpu::CallbackMode::AllowSpontaneous,
            [context, resolve, reject, label, creationRuntime,
             deviceLostBinding](wgpu::RequestDeviceStatus status,
                                wgpu::Device device, wgpu::StringView message) {
              if (message.length) {
                fprintf(stderr, "%s", message.data);
              }

              if (status != wgpu::RequestDeviceStatus::Success || !device) {
                std::string error =
                    message.length ? std::string(message.data, message.length)
                                   : "Failed to request device";
                reject(NamedError("OperationError", error));
                return;
              }

              device.SetLoggingCallback(
                  [](wgpu::LoggingType type, wgpu::StringView msg,
                     jsi::Runtime *creationRuntime) {
                    if (creationRuntime == nullptr) {
                      return;
                    }
                    const char *logLevel = "";
                    switch (type) {
                    case wgpu::LoggingType::Warning:
                      logLevel = "Warning";
                      Logger::warnToJavascriptConsole(
                          *creationRuntime, std::string(msg.data, msg.length));
                      break;
                    case wgpu::LoggingType::Error:
                      logLevel = "Error";
                      Logger::errorToJavascriptConsole(
                          *creationRuntime, std::string(msg.data, msg.length));
                      break;
                    case wgpu::LoggingType::Verbose:
                      logLevel = "Verbose";
                      break;
                    case wgpu::LoggingType::Info:
                      logLevel = "Info";
                      break;
                    default:
                      logLevel = "Unknown";
                      Logger::logToConsole("%s: %.*s", logLevel,
                                           static_cast<int>(msg.length),
                                           msg.data);
                    }
                  },
                  creationRuntime);

              auto deviceHost =
                  std::make_shared<GPUDevice>(std::move(device), context, label,
                                              GPUDevice::Origin::Requested);
              *deviceLostBinding = deviceHost;

              // Register the device in the static registry so the uncaptured
              // error callback can find it
              GPUDevice::registerDevice(deviceHost->get().Get(),
                                        deviceHost.get());

              resolve([deviceHost = std::move(deviceHost)](
                          jsi::Runtime &runtime) mutable {
                return JSIConverter<std::shared_ptr<GPUDevice>>::toJSI(
                    runtime, deviceHost);
              });
            });
      });
}

std::unordered_set<std::string> GPUAdapter::getFeatures() {
  wgpu::SupportedFeatures supportedFeatures;
  _instance.GetFeatures(&supportedFeatures);
  std::unordered_set<std::string> result;
  for (size_t i = 0; i < supportedFeatures.featureCount; ++i) {
    std::string name;
    convertEnumToJSUnion(supportedFeatures.features[i], &name);
    if (name != "") {
      result.insert(name);
    }
  }
  return result;
}

std::shared_ptr<GPUSupportedLimits> GPUAdapter::getLimits() {
  auto limits = GPUSupportedLimits::from(_instance);
  if (!limits) {
    throw std::runtime_error("Failed to get limits");
  }
  return limits;
}

std::shared_ptr<GPUAdapterInfo> GPUAdapter::getInfo() {
  return GPUAdapterInfo::fromAdapter(_instance);
}

} // namespace rnwgpu
