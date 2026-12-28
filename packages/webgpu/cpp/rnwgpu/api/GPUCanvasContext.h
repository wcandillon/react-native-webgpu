#pragma once

#include <cstdint>
#include <memory>
#include <mutex>
#include <string>
#include <utility>
#include <variant>

#include "Unions.h"

#include "webgpu/webgpu_cpp.h"

#include "NativeObject.h"

#include "Canvas.h"
#include "GPU.h"
#include "GPUCanvasConfiguration.h"
#include "GPUTexture.h"
#include "SurfaceRegistry.h"

namespace rnwgpu {

namespace jsi = facebook::jsi;

class GPUCanvasContext : public NativeObject<GPUCanvasContext> {
public:
  static constexpr const char *CLASS_NAME = "GPUCanvasContext";

  GPUCanvasContext(std::shared_ptr<GPU> gpu, int contextId, int width,
                   int height)
      : NativeObject(CLASS_NAME), _gpu(std::move(gpu)) {
    _canvas = std::make_shared<Canvas>(nullptr, width, height);
    auto &registry = rnwgpu::SurfaceRegistry::getInstance();
    _surfaceInfo =
        registry.getSurfaceInfoOrCreate(contextId, _gpu->get(), width, height);
  }

  // A context presenting to a surface of its own rather than a view's, outside
  // of the registry (see RNWebGPU::MakeWebGPUCanvasContextFromNativeWindow).
  GPUCanvasContext(std::shared_ptr<GPU> gpu,
                   std::shared_ptr<SurfaceInfo> surfaceInfo, int width,
                   int height)
      : NativeObject(CLASS_NAME), _surfaceInfo(std::move(surfaceInfo)),
        _gpu(std::move(gpu)) {
    _canvas = std::make_shared<Canvas>(nullptr, width, height);
  }

public:
  std::string getBrand() { return CLASS_NAME; }

  std::shared_ptr<Canvas> getCanvas() { return _canvas; }

  static void definePrototype(jsi::Runtime &runtime, jsi::Object &prototype) {
    installGetter(runtime, prototype, "__brand", &GPUCanvasContext::getBrand);
    installGetter(runtime, prototype, "canvas", &GPUCanvasContext::getCanvas);
    installMethodWithRuntime(runtime, prototype, "configure",
                             &GPUCanvasContext::configure);
    installMethod(runtime, prototype, "unconfigure",
                  &GPUCanvasContext::unconfigure);
    installMethod(runtime, prototype, "getConfiguration",
                  &GPUCanvasContext::getConfiguration);
    installMethod(runtime, prototype, "getCurrentTexture",
                  &GPUCanvasContext::getCurrentTexture);
    installMethod(runtime, prototype, "present", &GPUCanvasContext::present);
  }

  // TODO: is this ok?
  inline const wgpu::Surface get() { return nullptr; }
  void configure(jsi::Runtime &runtime,
                 std::shared_ptr<GPUCanvasConfiguration> configuration);
  void unconfigure();
  // What configure() was given, defaults included, or null.
  std::variant<std::nullptr_t, std::shared_ptr<GPUCanvasConfiguration>>
  getConfiguration();
  std::shared_ptr<GPUTexture> getCurrentTexture();
  // Present is explicit on every runtime (main JS, Reanimated UI, and dedicated
  // worklet runtimes). It runs synchronously on the calling thread, preserving
  // Dawn surface thread-affinity; frames rendered offscreen (no surface
  // attached) are skipped. It is also the end-of-frame boundary at which a
  // newly attached native surface is adopted (see SurfaceInfo).
  void present();

private:
  std::shared_ptr<Canvas> _canvas;
  std::shared_ptr<SurfaceInfo> _surfaceInfo;
  std::shared_ptr<GPU> _gpu;
  // Guarded by _configurationMutex: contexts can be driven from worklet
  // runtimes.
  std::mutex _configurationMutex;
  std::shared_ptr<GPUCanvasConfiguration> _configuration;
  // The current frame's texture, valid while
  // _surfaceInfo->isCurrentFrame(_currentTextureEpoch). Guarded by
  // _currentTextureMutex: contexts can be driven from worklet runtimes.
  std::mutex _currentTextureMutex;
  std::shared_ptr<GPUTexture> _currentTexture;
  uint64_t _currentTextureEpoch = 0;
  // Whether configure() already warned that its colorSpace or toneMapping
  // differs from the Canvas props the layer was tagged with (Apple only).
  bool _warnedLayerColorSpace = false;
};

} // namespace rnwgpu
