#include "GPU.h"

#include <cstdio>
#include <memory>
#include <optional>
#include <string>
#include <unordered_set>
#include <utility>
#include <vector>

#include "Convertors.h"
#include "JSIConverter.h"
#include "WebGPURuntime.h"
#include "rnwgpu/async/RuntimeContext.h"

namespace rnwgpu {

GPU::GPU(jsi::Runtime & /*runtime*/)
    : NativeObject(CLASS_NAME), _instance(WebGPURuntime::shared().instance()) {}

async::AsyncTaskHandle GPU::requestAdapter(
    jsi::Runtime &runtime,
    std::optional<std::shared_ptr<GPURequestAdapterOptions>> options) {
  wgpu::RequestAdapterOptions aOptions;
  Convertor conv;
  if (!conv(aOptions, options)) {
    throw std::runtime_error("Failed to convert GPUDeviceDescriptor");
  }
#ifdef __APPLE__
  constexpr auto kDefaultBackendType = wgpu::BackendType::Metal;
#else
  constexpr auto kDefaultBackendType = wgpu::BackendType::Vulkan;
#endif
  aOptions.backendType = kDefaultBackendType;

  // "core" is the default. "compatibility" also finds the GPUs that miss a
  // core limit (textures of 4096 px on a PowerVR GE8320, 4 color attachments
  // on a Mali-G71). Any other level resolves to null, as in the spec.
  const std::string featureLevel =
      options.has_value() ? options.value()->featureLevel.value_or("core")
                          : "core";
  const bool isKnownLevel =
      featureLevel == "core" || featureLevel == "compatibility";
  aOptions.featureLevel = featureLevel == "compatibility"
                              ? wgpu::FeatureLevel::Compatibility
                              : wgpu::FeatureLevel::Core;

  // Per-runtime context: async ops requested on this runtime resolve on this
  // runtime's own thread (see RuntimeContext).
  auto context = async::RuntimeContext::getOrCreate(runtime, _instance);
  return context->postTask(
      [this, aOptions, isKnownLevel,
       context](const async::AsyncTaskHandle::ResolveFunction &resolve,
                const async::AsyncTaskHandle::RejectFunction &reject)
          -> std::optional<wgpu::Future> {
        if (!isKnownLevel) {
          resolve([](jsi::Runtime &) { return jsi::Value::null(); });
          return std::nullopt;
        }
        return _instance.RequestAdapter(
            &aOptions, wgpu::CallbackMode::AllowSpontaneous,
            [context, resolve, reject](wgpu::RequestAdapterStatus status,
                                       wgpu::Adapter adapter,
                                       wgpu::StringView message) {
              if (message.length) {
                fprintf(stderr, "%s", message.data);
              }

              if (status == wgpu::RequestAdapterStatus::Success && adapter) {
                auto adapterHost =
                    std::make_shared<GPUAdapter>(std::move(adapter), context);
                auto result =
                    std::variant<std::nullptr_t, std::shared_ptr<GPUAdapter>>(
                        adapterHost);
                resolve([result =
                             std::move(result)](jsi::Runtime &runtime) mutable {
                  return JSIConverter<decltype(result)>::toJSI(runtime, result);
                });
              } else {
                auto result =
                    std::variant<std::nullptr_t, std::shared_ptr<GPUAdapter>>(
                        nullptr);
                resolve([result =
                             std::move(result)](jsi::Runtime &runtime) mutable {
                  return JSIConverter<decltype(result)>::toJSI(runtime, result);
                });
              }
            });
      });
}

std::unordered_set<std::string> GPU::getWgslLanguageFeatures() {
  wgpu::SupportedWGSLLanguageFeatures supportedFeatures = {};
  _instance.GetWGSLLanguageFeatures(&supportedFeatures);

  std::unordered_set<std::string> result;
  for (size_t i = 0; i < supportedFeatures.featureCount; i++) {
    wgpu::WGSLLanguageFeatureName feature = supportedFeatures.features[i];
    std::string name;
    switch (feature) {
    case wgpu::WGSLLanguageFeatureName::ReadonlyAndReadwriteStorageTextures:
      name = "readonly_and_readwrite_storage_textures";
      break;
    case wgpu::WGSLLanguageFeatureName::Packed4x8IntegerDotProduct:
      name = "packed_4x8_integer_dot_product";
      break;
    case wgpu::WGSLLanguageFeatureName::UnrestrictedPointerParameters:
      name = "unrestricted_pointer_parameters";
      break;
    case wgpu::WGSLLanguageFeatureName::PointerCompositeAccess:
      name = "pointer_composite_access";
      break;
    case wgpu::WGSLLanguageFeatureName::ChromiumTestingUnimplemented:
      name = "chromium_testing_unimplemented";
      break;
    case wgpu::WGSLLanguageFeatureName::ChromiumTestingUnsafeExperimental:
      name = "chromium_testing_unsafe_experimental";
      break;
    case wgpu::WGSLLanguageFeatureName::ChromiumTestingExperimental:
      name = "chromium_testing_experimental";
      break;
    case wgpu::WGSLLanguageFeatureName::ChromiumTestingShippedWithKillswitch:
      name = "chromium_testing_shipped_with_killswitch";
      break;
    case wgpu::WGSLLanguageFeatureName::ChromiumTestingShipped:
      name = "chromium_testing_shipped";
      break;
    }
    result.insert(name);
  }
  return result;
}

wgpu::TextureFormat GPU::getPreferredCanvasFormat() {
#if defined(__ANDROID__)
  return wgpu::TextureFormat::RGBA8Unorm;
#else
  return wgpu::TextureFormat::BGRA8Unorm;
#endif // defined(__ANDROID__)
}

} // namespace rnwgpu
