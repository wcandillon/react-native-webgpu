#include "GPUCanvasContext.h"
#include "Convertors.h"
#include "RNWebGPUManager.h"
#include "WGPULogger.h"
#include <algorithm>
#include <memory>
#include <mutex>
#include <string>
#include <utility>
#include <vector>

namespace rnwgpu {

namespace {

const char *colorSpaceName(CanvasColorSpace colorSpace) {
  return colorSpace == CanvasColorSpace::DisplayP3 ? "display-p3" : "srgb";
}

const char *toneMappingModeName(CanvasToneMappingMode mode) {
  return mode == CanvasToneMappingMode::Extended ? "extended" : "standard";
}

const char *presentModeName(wgpu::PresentMode mode) {
  switch (mode) {
  case wgpu::PresentMode::FifoRelaxed:
    return "fifo-relaxed";
  case wgpu::PresentMode::Immediate:
    return "immediate";
  case wgpu::PresentMode::Mailbox:
    return "mailbox";
  default:
    return "fifo";
  }
}

} // namespace

void GPUCanvasContext::configure(
    jsi::Runtime &runtime,
    std::shared_ptr<GPUCanvasConfiguration> configuration) {
  Convertor conv;
  wgpu::SurfaceConfiguration surfaceConfiguration;
  surfaceConfiguration.device = configuration->device->get();
  if (!conv(surfaceConfiguration.usage, configuration->usage) ||
      !conv(surfaceConfiguration.format, configuration->format)) {
    throw std::runtime_error("Error with SurfaceConfiguration");
  }
  // viewFormats are deep-copied into SurfaceInfo (which outlives this call);
  // Convertor-allocated arrays would dangle.
  std::vector<wgpu::TextureFormat> viewFormats;
  if (configuration->viewFormats.has_value()) {
    viewFormats = configuration->viewFormats.value();
  }

#ifdef __APPLE__
  surfaceConfiguration.alphaMode = configuration->alphaMode;
  // The layer of a Canvas is tagged on the main thread when it mounts, from
  // its colorSpace and toneMapping props, and keeps that tag: tagging it from
  // here would commit a CATransaction off the main thread. Say so when the
  // configuration asks for something else, once per context.
  const CanvasLayerColorSpace requested{configuration->colorSpace,
                                        configuration->toneMappingMode};
  auto layerColorSpace = _surfaceInfo->getLayerColorSpace();
  if (!_warnedLayerColorSpace && layerColorSpace.has_value() &&
      *layerColorSpace != requested) {
    _warnedLayerColorSpace = true;
    std::string message =
        std::string("[WebGPU] configure() asks for colorSpace \"") +
        colorSpaceName(requested.colorSpace) + "\" and toneMapping \"" +
        toneMappingModeName(requested.toneMappingMode) +
        "\", but the canvas was mounted with colorSpace \"" +
        colorSpaceName(layerColorSpace->colorSpace) + "\" and toneMapping \"" +
        toneMappingModeName(layerColorSpace->toneMappingMode) +
        "\". On iOS and macOS these come from the colorSpace and toneMapping "
        "props of the Canvas, read when it mounts: pass the same values there.";
    try {
      Logger::warnToJavascriptConsole(runtime, message);
    } catch (const jsi::JSIException &) {
      // A runtime without a console (a bare worklet runtime).
    }
  }
#endif
  surfaceConfiguration.presentMode = configuration->presentMode;
  _surfaceInfo->configure(surfaceConfiguration, std::move(viewFormats));
  warnRejectedPresentMode(runtime);
}

void GPUCanvasContext::warnRejectedPresentMode(jsi::Runtime &runtime) {
  const auto rejected = _surfaceInfo->takeRejectedPresentMode();
  if (rejected == wgpu::PresentMode::Undefined ||
      rejected == _warnedPresentMode) {
    return;
  }
  _warnedPresentMode = rejected;
  try {
    Logger::warnToJavascriptConsole(
        runtime, std::string("[WebGPU] presentMode \"") +
                     presentModeName(rejected) +
                     "\" is not supported by this canvas surface; using "
                     "\"fifo\" instead.");
  } catch (const jsi::JSIException &) {
    // A runtime without a console (a bare worklet runtime).
  }
}

void GPUCanvasContext::unconfigure() { _surfaceInfo->unconfigure(); }

std::shared_ptr<GPUTexture>
GPUCanvasContext::getCurrentTexture(jsi::Runtime &runtime) {
  if (!_surfaceInfo->isConfigured()) {
    // Web parity: on the web this is an InvalidStateError, not a crash.
    throw std::runtime_error(
        "[WebGPU] getCurrentTexture() called on a canvas context that is not "
        "configured; call context.configure() first");
  }
  // The drawing buffer tracks canvas.width/height (like on the web); resize it
  // lazily when they changed. Sizes are clamped to 1 so a canvas that has not
  // been laid out yet (0x0) keeps working.
  auto prevSize = _surfaceInfo->getConfig();
  auto width = std::max(1, _canvas->getWidth());
  auto height = std::max(1, _canvas->getHeight());
  auto sizeHasChanged = prevSize.width != static_cast<uint32_t>(width) ||
                        prevSize.height != static_cast<uint32_t>(height);
  if (sizeHasChanged) {
    _surfaceInfo->reconfigure(width, height);
  }

  // Keep both the native texture and its JS wrapper stable until the frame
  // ends. NativeObject::create already caches JS wrappers by native identity.
  // The frame ends on any SurfaceInfo transition (present, configure, resize,
  // unconfigure, surface detach or adoption), tracked by its frame epoch.
  std::lock_guard<std::mutex> lock(_currentTextureMutex);
  if (_currentTexture && _surfaceInfo->isCurrentFrame(_currentTextureEpoch)) {
    return _currentTexture;
  }
  _currentTexture.reset();

  auto texture = _surfaceInfo->getCurrentTexture(&_currentTextureEpoch);
  // The surface may have attached, and so been configured, just now.
  warnRejectedPresentMode(runtime);
  if (texture == nullptr) {
    throw std::runtime_error(
        "[WebGPU] getCurrentTexture() failed to acquire a texture");
  }

  auto size = _surfaceInfo->getSize();
  _canvas->setClientWidth(size.width);
  _canvas->setClientHeight(size.height);

  // Pass reportsMemoryPressure=false to avoid triggering spurious Hermes GC
  // cycles every frame since the canvas texture doesn't own the buffer.
  _currentTexture = std::make_shared<GPUTexture>(texture, "", false);
  return _currentTexture;
}

void GPUCanvasContext::present() {
  // presentFrame() is the end-of-frame boundary: it presents when this frame's
  // texture was acquired from the on-screen surface (offscreen and dropped
  // frames are skipped), clears the frame state, and adopts any surface that
  // attached while the frame was in flight.
  _surfaceInfo->presentFrame();
}

} // namespace rnwgpu
