#pragma once

#include <algorithm>
#include <atomic>
#include <cstdint>
#include <functional>
#include <memory>
#include <mutex>
#include <optional>
#include <shared_mutex>
#include <stdexcept>
#include <unordered_map>
#include <utility>
#include <vector>

#include "webgpu/webgpu_cpp.h"

#include "CanvasColorSpace.h"
#include "CanvasStats.h"
#include "WebGPURuntime.h"

#ifdef __APPLE__
namespace dawn::native::metal {
void WaitForCommandsToBeScheduled(WGPUDevice device);
} // namespace dawn::native::metal
#endif

namespace rnwgpu {

struct NativeInfo {
  void *nativeSurface;
  int width;
  int height;
};

struct Size {
  int width;
  int height;
};

// Invoked with the platform's native surface pointer once SurfaceInfo is done
// with it, so the platform can drop the reference it acquired on our behalf
// (ANativeWindow_release on Android, CFBridgingRelease of the retained
// CAMetalLayer on Apple platforms). May run on any thread.
using NativeSurfaceReleaser = std::function<void(void *)>;

// Bridges the asynchronous native surface lifecycle (surfaces appear and
// disappear on the platform UI thread) with the synchronous WebGPU canvas API
// (the JS render loop must always be able to acquire a texture).
//
// Ownership & threading model:
// - A registry entry is created on first use (by whichever of JS/native gets
//   there first) and lives exactly as long as its JS Canvas: contextIds are
//   never reused, not even across a reload (see allocateContextId). It is
//   removed by the native view's teardown (MetalView dealloc /
//   WebGPUViewManager.onDropViewInstance) when a surface is attached, or by
//   RNWebGPU.destroyContext (the Canvas unmount cleanup) when none ever was —
//   see RNWebGPU::destroyContext for why the split. Surface destruction alone
//   (backgrounding, TextureView teardown) never removes an entry; it only
//   detaches the surface.
// - Attaching a surface is LATCHED: the UI thread stores it as pending
//   (attachSurface) and it is adopted at the next frame boundary — start of
//   getCurrentTexture or end of presentFrame — on whichever thread renders
//   (main JS, Reanimated UI, or a worklet runtime). This preserves Dawn
//   surface thread-affinity and guarantees a surface is never swapped in the
//   middle of a frame. For contexts that are not actively rendering,
//   RNWebGPUManager::flushPendingSurfaceTransition applies the attach from the
//   JS thread instead.
// - Detaching (switchToOffscreen) is IMMEDIATE, because the platform destroys
//   the surface as soon as its callback returns. A configured context falls
//   back to rendering into an offscreen texture, so a running render loop
//   keeps working; the in-flight frame, if any, is dropped at present(). When
//   a new surface attaches, the latest offscreen frame is blitted onto it so
//   content appears without waiting for the next render — the same mechanism
//   that gives a fast time-to-first-frame when rendering starts before the
//   native surface exists.
class SurfaceInfo {
public:
  // releaseSurfaceOnUnconfigure is for a surface on a window the caller
  // handed in (see SurfaceRegistry::makeUnregisteredSurfaceInfo), which no
  // view attaches or detaches: unconfigure() then destroys the Dawn surface
  // rather than only unconfiguring it, and configure() makes a new one for
  // the same window. On Android, a window keeps the buffers it handed to the
  // swapchain until the VkSurfaceKHR is destroyed, which Surface::Unconfigure
  // does not do (it parks the swapchain for the next Configure): a MediaCodec
  // input surface would otherwise keep them until the context is garbage
  // collected. The window itself is retained until the SurfaceInfo is
  // destroyed.
  SurfaceInfo(wgpu::Instance gpu, int width, int height,
              bool releaseSurfaceOnUnconfigure = false)
      : _gpu(std::move(gpu)), _width(width), _height(height),
        _releaseSurfaceOnUnconfigure(releaseSurfaceOnUnconfigure) {}

  ~SurfaceInfo() {
    // Drop the Dawn objects before releasing the native surfaces they borrow.
    _surface = nullptr;
#if defined(__ANDROID__)
    // DAWN_WORKAROUND_DEVICE_DESTROY_BEFORE_SURFACE_RELEASE
    _surfaceDevice = nullptr;
#endif
    _pendingSurface = nullptr;
    _texture = nullptr;
    if (_pendingReleaser && _pendingNativeSurface) {
      _pendingReleaser(_pendingNativeSurface);
    }
    if (_releaser && _nativeSurface) {
      _releaser(_nativeSurface);
    }
  }

  // --- Platform UI thread ---------------------------------------------------

  // Store a newly created on-screen surface. It becomes active at the next
  // frame boundary (applyPendingAttach); callers should follow up with
  // RNWebGPUManager::flushPendingSurfaceTransition so contexts that are not
  // currently rendering also pick it up.
  void attachSurface(void *nativeSurface, wgpu::Surface surface,
                     NativeSurfaceReleaser releaser) {
    void *replacedSurface = nullptr;
    NativeSurfaceReleaser replacedReleaser;
    {
      std::unique_lock<std::shared_mutex> lock(_mutex);
      if (_hasPendingAttach) {
        // Replaced before it was ever adopted.
        replacedSurface = _pendingNativeSurface;
        replacedReleaser = std::move(_pendingReleaser);
      }
      _hasPendingAttach = true;
      _pendingNativeSurface = nativeSurface;
      _pendingSurface = std::move(surface);
      _pendingReleaser = std::move(releaser);
    }
    if (replacedReleaser && replacedSurface) {
      replacedReleaser(replacedSurface);
    }
  }

#ifdef __APPLE__
  // The colorSpace and toneMapping the platform view tagged its layer with
  // when the canvas mounted, which configure() is checked against (see
  // GPUCanvasContext::configure). Unset until a view attaches.
  void setLayerColorSpace(CanvasLayerColorSpace colorSpace) {
    std::unique_lock<std::shared_mutex> lock(_mutex);
    _layerColorSpace = colorSpace;
  }

  std::optional<CanvasLayerColorSpace> getLayerColorSpace() {
    std::shared_lock<std::shared_mutex> lock(_mutex);
    return _layerColorSpace;
  }
#endif

  // The platform surface is being destroyed: detach immediately. If the
  // context is configured, rendering continues into an offscreen texture whose
  // content is blitted to the next attached surface; present() no-ops until
  // then. Safe to call when already offscreen.
  void switchToOffscreen() { detach(/* createFallbackTexture = */ true); }

  // Detach without creating the offscreen fallback: used when the context is
  // being destroyed and nothing will consume further frames.
  void detachSurface() { detach(/* createFallbackTexture = */ false); }

  // Reflects native view layout changes. Does not resize the drawing buffer:
  // that tracks canvas.width/height (like on the web), see
  // GPUCanvasContext::getCurrentTexture.
  void resize(int newWidth, int newHeight) {
    std::unique_lock<std::shared_mutex> lock(_mutex);
    _width = newWidth;
    _height = newHeight;
  }

  // --- Frame boundary (rendering thread, or the JS thread via
  // RNWebGPUManager::flushPendingSurfaceTransition) ---------------------------

  // Adopt a pending surface if no frame is in flight: configure it and, if
  // frames were rendered offscreen, blit the most recent one onto it and
  // present it, so content shows up without waiting for the render loop.
  // Safe to call from any thread; no-ops when there is nothing pending.
  //
  // supersedeInFlightFrame is set by the rendering thread when it starts a new
  // frame: a previous frame that never presented is abandoned and must not
  // block adoption. The flush path (other threads) leaves it false so it never
  // swaps the surface under a frame that is genuinely in flight.
  void applyPendingAttach(bool supersedeInFlightFrame = false) {
    bool presentBlit = false;
    bool blitHasFrame = false;
    uint64_t blitEpoch = 0;
    wgpu::Device device = nullptr;
    void *replacedSurface = nullptr;
    NativeSurfaceReleaser replacedReleaser;
    {
      std::unique_lock<std::shared_mutex> lock(_mutex);
      if (supersedeInFlightFrame) {
        _frameInFlight = false;
        _acquiredFromSurface = false;
      }
      if (!_hasPendingAttach || _frameInFlight) {
        return;
      }
      // Attach over attach without a detach in between: replace. Ownership
      // tracks the native window pointer, not the Dawn surface handle (which
      // can be null if surface creation failed).
      replacedSurface = _nativeSurface;
      replacedReleaser = std::move(_releaser);
      _surface = std::move(_pendingSurface);
#if defined(__ANDROID__)
      // DAWN_WORKAROUND_DEVICE_DESTROY_BEFORE_SURFACE_RELEASE
      _surfaceDevice = nullptr;
#endif
      _nativeSurface = _pendingNativeSurface;
      _releaser = std::move(_pendingReleaser);
      _hasPendingAttach = false;
      _pendingNativeSurface = nullptr;
      _frameEpoch++;

      // _surface can be null here when Dawn surface creation failed for a
      // valid native window; the context then just keeps rendering offscreen.
      if (_config.device != nullptr && _surface) {
        bool blit = _texture != nullptr;
        // The blit needs CopyDst on the surface. Configure with a widened
        // copy while keeping _config at the usage the user asked for, so any
        // later reconfigure drops the extra flag again.
        wgpu::SurfaceConfiguration config = _config;
        if (blit) {
          config.usage |= wgpu::TextureUsage::CopyDst;
        }
        configureSurfaceLocked(config);
        if (blit) {
          presentBlit = blitOffscreenToSurfaceLocked();
          blitHasFrame = _offscreenAcquired;
          device = _config.device;
          // Consumed either way; on failure the next frame renders fresh.
          _texture = nullptr;
          blitEpoch = _frameEpoch;
        }
      }
    }
    if (replacedReleaser && replacedSurface) {
      replacedReleaser(replacedSurface);
    }
    if (presentBlit) {
      const auto start = canvasTimeMs();
#ifdef __APPLE__
      if (device) {
        dawn::native::metal::WaitForCommandsToBeScheduled(device.Get());
      }
#endif
      std::unique_lock<std::shared_mutex> lock(_mutex);
      // Present only if the blitted texture is still the surface's current
      // one. The epoch changes on any acquire, present, configure, detach, or
      // adoption, so a frame that started - even one that already completed -
      // or any other transition while we were unlocked skips this present
      // (their newer content stands; presenting here would be a Dawn
      // present-without-acquire error).
      if (_surface && !_frameInFlight && _frameEpoch == blitEpoch) {
        // A fallback can exist just because configure() or detach() created
        // one. Only a buffer handed to the renderer can be its first frame.
        presentLocked(start, blitHasFrame);
      }
    }
  }

  // --- Rendering thread
  // -------------------------------------------------------

  // The colorspace of a CAMetalLayer is not set here: the platform view tags
  // the layer on the main thread as the canvas mounts (see
  // apple/MetalLayerColorSpace.h), so that nothing here changes the layer in
  // a CATransaction of the calling thread.
  void configure(wgpu::SurfaceConfiguration &newConfig,
                 std::vector<wgpu::TextureFormat> viewFormats) {
    applyPendingAttach(/* supersedeInFlightFrame = */ true);
    std::unique_lock<std::shared_mutex> lock(_mutex);
    _viewFormats = std::move(viewFormats);
    _config = newConfig;
    // The caller's viewFormats storage dies with the call; point the stored
    // configuration at our own copy.
    _config.viewFormats = _viewFormats.empty() ? nullptr : _viewFormats.data();
    _config.viewFormatCount = _viewFormats.size();
    // The drawing buffer starts at the canvas size. Clamp so a canvas that has
    // not been laid out yet (0x0) configures instead of erroring.
    _config.width = std::max(1, _width);
    _config.height = std::max(1, _height);
    _texture = nullptr;
    _frameEpoch++;
    if (_releaseSurfaceOnUnconfigure && !_surface && _nativeSurface) {
      // unconfigure() destroyed the surface; make a new one for the window.
      recreateSurfaceLocked();
    }
    _configureLocked();
  }

  // Resize the drawing buffer (canvas.width/height changed).
  void reconfigure(int newWidth, int newHeight) {
    std::unique_lock<std::shared_mutex> lock(_mutex);
    if (_config.device == nullptr) {
      return;
    }
    _config.width = std::max(1, newWidth);
    _config.height = std::max(1, newHeight);
    _texture = nullptr;
    _frameEpoch++;
    _configureLocked();
  }

  void unconfigure() {
    std::unique_lock<std::shared_mutex> lock(_mutex);
    if (_surface) {
      if (_releaseSurfaceOnUnconfigure) {
        // Destroy the surface, and so its swapchain, while their device is
        // still alive. The window is kept: configure() makes a new surface
        // for it (see the constructor).
        _surface = nullptr;
#if defined(__ANDROID__)
        // DAWN_WORKAROUND_DEVICE_DESTROY_BEFORE_SURFACE_RELEASE
        _surfaceDevice = nullptr;
#endif
      } else {
        _surface.Unconfigure();
      }
    }
    _texture = nullptr;
    _config = {};
    _viewFormats.clear();
    _acquiredFromSurface = false;
    _frameEpoch++;
  }

  bool isConfigured() {
    std::shared_lock<std::shared_mutex> lock(_mutex);
    return _config.device != nullptr;
  }

  // DAWN_WORKAROUND_DEVICE_DESTROY_BEFORE_SURFACE_RELEASE
  // Called right before `device` is destroyed. If the Dawn surface holds a
  // swapchain for that device, drop the surface now, while the device is
  // still alive, and recreate an unconfigured one for the same native window
  // so a later configure() with another device still renders on screen.
  //
  // Why: on Vulkan, tearing a swapchain down (SwapChain::DetachFromSurfaceImpl)
  // goes through the device's FencedDeleter. Dawn only tears it down when the
  // surface is reconfigured or destroyed, and Unconfigure() is not enough (it
  // parks the swapchain as "recycled" for the next Configure). So when the
  // native view is dropped after device.destroy(), ~Surface dereferences the
  // dead device (SIGSEGV, fault addr 0x20). Android only: Metal's detach does
  // not touch the device, and this must not change behaviour there.
  //
  // Remove once the pinned Dawn contains the upstream fix; the check in
  // scripts/check-dawn.ts fails when binaries.json selects another Dawn
  // commit, so that decision is not forgotten.
  void releaseSurfaceForDevice(const wgpu::Device &device) {
#if defined(__ANDROID__)
    std::unique_lock<std::shared_mutex> lock(_mutex);
    if (!_surface || !_surfaceDevice || _surfaceDevice.Get() != device.Get()) {
      return;
    }
    // Left unconfigured: _config still names the destroyed device, and
    // configuring against it would only raise a validation error. The next
    // configure() from JS (or a surface re-attach) configures it.
    recreateSurfaceLocked();
#else
    (void)device;
#endif
  }

  // True while a native view owns a surface for this context (attached or
  // pending adoption). Used to decide which side retires the registry entry:
  // the native view's teardown when a surface exists, the JS Canvas cleanup
  // otherwise (see RNWebGPU::destroyContext).
  bool hasNativeSurface() {
    std::shared_lock<std::shared_mutex> lock(_mutex);
    return _nativeSurface != nullptr || _hasPendingAttach;
  }

  // Returns the texture for the current frame: the surface's swapchain texture
  // when a surface is attached and healthy, an offscreen texture otherwise.
  // Never returns null; throws when called before configure(). When frameEpoch
  // is given, it receives the epoch identifying this frame (see
  // isCurrentFrame).
  wgpu::Texture getCurrentTexture(uint64_t *frameEpoch = nullptr) {
    // Start-of-frame boundary; a new acquire supersedes any previous frame
    // that never presented.
    applyPendingAttach(/* supersedeInFlightFrame = */ true);
    std::unique_lock<std::shared_mutex> lock(_mutex);
    if (_config.device == nullptr) {
      throw std::runtime_error(
          "[WebGPU] getCurrentTexture() called on a canvas context that is "
          "not configured; call context.configure() first");
    }
    _frameInFlight = true;
    _acquiredFromSurface = false;
    _frameEpoch++;
    if (frameEpoch) {
      *frameEpoch = _frameEpoch;
    }
    const auto start = canvasTimeMs();
    using Acquisition = CanvasFrameStats::Acquisition;
    const bool triedSurface = _surface != nullptr;
    if (triedSurface) {
      auto texture = acquireSurfaceTextureLocked();
      if (texture) {
        _acquiredFromSurface = true;
        _frames.onAcquire(Acquisition::Surface, canvasTimeMs() - start);
        return texture;
      }
      // The surface is transiently unusable (e.g. mid-resize, lost while
      // backgrounding): fall back to an offscreen texture so the render loop
      // survives; this frame is simply not presented.
    }
    if (!_texture) {
      _texture = createOffscreenTextureLocked();
    }
    _offscreenAcquired = true;
    _frames.onAcquire(triedSurface ? Acquisition::SurfaceFailure
                                   : Acquisition::Offscreen,
                      canvasTimeMs() - start);
    return _texture;
  }

  // True while the frame started by the getCurrentTexture() call that
  // returned frameEpoch is still the current one: nothing presented,
  // configured, resized, unconfigured, detached, or adopted a surface since.
  // A pending attach also ends it, so a frame that never presents cannot block
  // adoption: the next getCurrentTexture() supersedes it, as an uncached call
  // would.
  bool isCurrentFrame(uint64_t frameEpoch) {
    std::shared_lock<std::shared_mutex> lock(_mutex);
    return _frameInFlight && !_hasPendingAttach && _frameEpoch == frameEpoch;
  }

  // Present the current frame. Runs synchronously on the thread that did
  // getCurrentTexture/submit (main JS, Reanimated UI, or a worklet runtime),
  // preserving Dawn surface thread-affinity. Frames whose texture was not
  // acquired from the attached surface (offscreen, detached mid-frame, or
  // acquire failure) are dropped. This is also the end-of-frame boundary: it
  // adopts a surface that attached while the frame was in flight.
  void presentFrame() {
    const auto start = canvasTimeMs();
#ifdef __APPLE__
    // Ensure command buffers are scheduled before presenting. Read the device
    // under a shared lock, then wait without holding it (the wait can block).
    wgpu::Device device;
    {
      std::shared_lock<std::shared_mutex> lock(_mutex);
      device = _config.device;
    }
    if (device) {
      dawn::native::metal::WaitForCommandsToBeScheduled(device.Get());
    }
#endif
#if defined(__ANDROID__)
    std::function<void()> framePresented;
#endif
    {
      std::unique_lock<std::shared_mutex> lock(_mutex);
      if (_surface && _acquiredFromSurface) {
        presentLocked(start, true);
#if defined(__ANDROID__)
        framePresented = _framePresented;
#endif
      }
      _acquiredFromSurface = false;
      _frameInFlight = false;
      _frameEpoch++;
    }
#if defined(__ANDROID__)
    if (framePresented) {
      framePresented();
    }
#endif
    applyPendingAttach();
  }

  NativeInfo getNativeInfo() {
    std::shared_lock<std::shared_mutex> lock(_mutex);
    // A surface that is still pending adoption is the one callers should see.
    void *native = _hasPendingAttach ? _pendingNativeSurface : _nativeSurface;
    return {.nativeSurface = native, .width = _width, .height = _height};
  }

  Size getSize() {
    std::shared_lock<std::shared_mutex> lock(_mutex);
    return {.width = _width, .height = _height};
  }

  wgpu::SurfaceConfiguration getConfig() {
    std::shared_lock<std::shared_mutex> lock(_mutex);
    return _config;
  }

  // The present mode the attached surface turned down since the last call, or
  // Undefined. The surface then runs in FIFO, the one mode every surface has.
  // Surfaces attach asynchronously, so configure() often cannot know yet: the
  // context polls this at the frame start too, to warn from JS.
  wgpu::PresentMode takeRejectedPresentMode() {
    return _rejectedPresentMode.exchange(wgpu::PresentMode::Undefined);
  }

  CanvasStats getStats() const {
    std::shared_lock<std::shared_mutex> lock(_mutex);
    CanvasStats stats{canvasTimeMs(), _frames};
    if (_config.device) {
      stats.width = _config.width;
      stats.height = _config.height;
      stats.format = _config.format;
      stats.attached = _surface != nullptr;
    }
    return stats;
  }

#if defined(__ANDROID__)
  // Invoked from the presenting thread (never under _mutex) after each frame
  // presentFrame() shows on the attached surface; the blit of the last
  // offscreen frame onto a newly attached surface does not count. The view
  // uses it to vote the display's refresh rate while the canvas animates
  // (see SurfaceFrameRateVote.java). Pass nullptr to unregister.
  void setFramePresentedCallback(std::function<void()> cb) {
    std::unique_lock<std::shared_mutex> lock(_mutex);
    _framePresented = std::move(cb);
  }
#endif

private:
  void detach(bool createFallbackTexture) {
    void *releasedSurfaces[2] = {nullptr, nullptr};
    NativeSurfaceReleaser releasers[2];
    {
      std::unique_lock<std::shared_mutex> lock(_mutex);
      // The platform is tearing surfaces down; a not-yet-adopted attach is
      // stale, cancel it.
      if (_hasPendingAttach) {
        _hasPendingAttach = false;
        _pendingSurface = nullptr;
        releasedSurfaces[0] = _pendingNativeSurface;
        releasers[0] = std::move(_pendingReleaser);
        _pendingNativeSurface = nullptr;
      }
      if (_surface) {
        if (createFallbackTexture && _config.device != nullptr) {
          _texture = createOffscreenTextureLocked();
        }
        _surface = nullptr;
#if defined(__ANDROID__)
        // DAWN_WORKAROUND_DEVICE_DESTROY_BEFORE_SURFACE_RELEASE
        _surfaceDevice = nullptr;
#endif
        // The in-flight frame (if any) rendered into the destroyed surface;
        // presentFrame() must not present it.
        _acquiredFromSurface = false;
      }
      _frameEpoch++;
      // Window ownership is independent of the Dawn surface handle (which can
      // be null if surface creation failed): always return the window.
      releasedSurfaces[1] = _nativeSurface;
      releasers[1] = std::move(_releaser);
      _nativeSurface = nullptr;
    }
    // Release outside the lock: the platform may do real work here.
    for (int i = 0; i < 2; i++) {
      if (releasers[i] && releasedSurfaces[i]) {
        releasers[i](releasedSurfaces[i]);
      }
    }
  }

  // All *Locked helpers below require _mutex to be held exclusively.

  void presentLocked(double start, bool hasFrame) {
    const auto status = _surface.Present();
    if (hasFrame) {
      _frames.onPresent(status, start, canvasTimeMs());
    }
  }

  wgpu::Texture createOffscreenTextureLocked() {
    _offscreenAcquired = false;
    wgpu::TextureDescriptor descriptor;
    // Union with the user's usage so offscreen frames stay compatible with
    // whatever they configured (e.g. CopySrc readbacks). RenderAttachment |
    // CopySrc | TextureBinding is what the fallback itself needs (rendering,
    // the attach blit, sampling).
    descriptor.usage = _config.usage | wgpu::TextureUsage::RenderAttachment |
                       wgpu::TextureUsage::CopySrc |
                       wgpu::TextureUsage::TextureBinding;
    descriptor.format = _config.format;
    descriptor.size.width = std::max(1u, _config.width);
    descriptor.size.height = std::max(1u, _config.height);
    descriptor.viewFormats = _config.viewFormats;
    descriptor.viewFormatCount = _config.viewFormatCount;
    return _config.device.CreateTexture(&descriptor);
  }

  // Acquire the surface's current texture, reconfiguring once when the surface
  // reports it is stale (rotation, resize, coming back from background).
  wgpu::Texture acquireSurfaceTextureLocked() {
    wgpu::SurfaceTexture surfaceTexture;
    _surface.GetCurrentTexture(&surfaceTexture);
    if (!isAcquireSuccess(surfaceTexture)) {
      if (surfaceTexture.status ==
          wgpu::SurfaceGetCurrentTextureStatus::Error) {
        return nullptr;
      }
      configureSurfaceLocked(_config);
      // DAWN_WORKAROUND_DEVICE_DESTROY_BEFORE_SURFACE_RELEASE: the reconfigure
      // may have replaced the surface and failed to create a new one.
      if (!_surface) {
        return nullptr;
      }
      _surface.GetCurrentTexture(&surfaceTexture);
      if (!isAcquireSuccess(surfaceTexture)) {
        return nullptr;
      }
    }
    return surfaceTexture.texture;
  }

  static bool isAcquireSuccess(const wgpu::SurfaceTexture &surfaceTexture) {
    return (surfaceTexture.status ==
                wgpu::SurfaceGetCurrentTextureStatus::SuccessOptimal ||
            surfaceTexture.status ==
                wgpu::SurfaceGetCurrentTextureStatus::SuccessSuboptimal) &&
           surfaceTexture.texture != nullptr;
  }

  // Copy the last offscreen frame onto the freshly attached surface. Returns
  // true when the copy was submitted and the surface should be presented.
  bool blitOffscreenToSurfaceLocked() {
    wgpu::SurfaceTexture surfaceTexture;
    _surface.GetCurrentTexture(&surfaceTexture);
    if (!isAcquireSuccess(surfaceTexture)) {
      return false;
    }

    wgpu::TexelCopyTextureInfo source = {};
    source.texture = _texture;
    wgpu::TexelCopyTextureInfo destination = {};
    destination.texture = surfaceTexture.texture;

    // The offscreen frame and the new surface can disagree on size (e.g. the
    // device rotated while detached); copy the shared region.
    wgpu::Extent3D size = {
        std::min(_texture.GetWidth(), surfaceTexture.texture.GetWidth()),
        std::min(_texture.GetHeight(), surfaceTexture.texture.GetHeight()), 1};

    wgpu::CommandEncoderDescriptor encoderDescriptor;
    wgpu::CommandEncoder encoder =
        _config.device.CreateCommandEncoder(&encoderDescriptor);
    encoder.CopyTextureToTexture(&source, &destination, &size);
    wgpu::CommandBuffer commands = encoder.Finish();
    _config.device.GetQueue().Submit(1, &commands);
    return true;
  }

  void _configureLocked() {
    if (_surface) {
      configureSurfaceLocked(_config);
    } else {
      _texture = createOffscreenTextureLocked();
    }
  }

  // Every Surface::Configure goes through here. Once the
  // DAWN_WORKAROUND_DEVICE_DESTROY_BEFORE_SURFACE_RELEASE lines are gone, this
  // is a plain wrapper around _surface.Configure.
  void configureSurfaceLocked(const wgpu::SurfaceConfiguration &config) {
#if defined(__ANDROID__)
    // DAWN_WORKAROUND_DEVICE_DESTROY_BEFORE_SURFACE_RELEASE
    // Vulkan refuses to switch a surface to another device and keeps the old
    // swapchain attached, so a device change (device swap, recovery after a
    // lost device, a re-run effect) is done with a fresh surface. This also
    // tears the old swapchain down while its device is still alive.
    if (_surfaceDevice && _surfaceDevice.Get() != config.device.Get()) {
      recreateSurfaceLocked();
      if (!_surface) {
        return;
      }
    }
#endif
    wgpu::SurfaceConfiguration supported = config;
    if (!supportsPresentModeLocked(config)) {
      _rejectedPresentMode = config.presentMode;
      supported.presentMode = wgpu::PresentMode::Fifo;
    }
    _surface.Configure(&supported);
#if defined(__ANDROID__)
    // DAWN_WORKAROUND_DEVICE_DESTROY_BEFORE_SURFACE_RELEASE
    _surfaceDevice = config.device;
#endif
  }

  bool supportsPresentModeLocked(const wgpu::SurfaceConfiguration &config) {
    if (config.presentMode == wgpu::PresentMode::Fifo) {
      return true;
    }
    wgpu::SurfaceCapabilities capabilities;
    if (_surface.GetCapabilities(config.device.GetAdapter(), &capabilities) !=
        wgpu::Status::Success) {
      return false;
    }
    const auto *end = capabilities.presentModes + capabilities.presentModeCount;
    return std::find(capabilities.presentModes, end, config.presentMode) != end;
  }

  // Replace _surface with a new, unconfigured surface for the same native
  // window: after unconfigure() destroyed it (see the constructor), or on
  // Android for DAWN_WORKAROUND_DEVICE_DESTROY_BEFORE_SURFACE_RELEASE, where
  // dropping the old one runs ~Surface, which detaches both the active and
  // the recycled swapchain against their still-alive device.
  void recreateSurfaceLocked() {
    _surface = nullptr;
#if defined(__ANDROID__)
    // DAWN_WORKAROUND_DEVICE_DESTROY_BEFORE_SURFACE_RELEASE
    _surfaceDevice = nullptr;
#endif
    // A frame acquired from the old surface can no longer be presented.
    _acquiredFromSurface = false;
    _frameEpoch++;
    if (_nativeSurface) {
      _surface = WebGPURuntime::makeSurface(_gpu, _nativeSurface);
    }
  }

  mutable std::shared_mutex _mutex;
#if defined(__ANDROID__)
  // DAWN_WORKAROUND_DEVICE_DESTROY_BEFORE_SURFACE_RELEASE
  // The device _surface was last configured with. Dawn keeps a swapchain for
  // that device inside the surface even after Unconfigure() (it is recycled
  // for the next Configure), so this outlives _config.device on purpose and
  // is only reset when _surface itself is dropped or replaced. Owning: Dawn
  // destroys a device when its last external reference goes away, which
  // would leave the swapchain with a dead device just like an explicit
  // destroy(). Declared before _surface so it is released after it.
  //
  // Android only: this is an extra owning reference to the device, and on
  // Metal (where the detach never touches the device) it would keep a
  // device alive past its last JS reference for no reason.
  wgpu::Device _surfaceDevice = nullptr;
#endif
  // Attached on-screen surface (null while offscreen).
  void *_nativeSurface = nullptr;
  wgpu::Surface _surface = nullptr;
  NativeSurfaceReleaser _releaser;
  std::atomic<wgpu::PresentMode> _rejectedPresentMode{
      wgpu::PresentMode::Undefined};
  // Offscreen fallback drawing buffer.
  wgpu::Texture _texture = nullptr;
  bool _offscreenAcquired = false;
  CanvasFrameStats _frames;
  // Surface attached by the UI thread, awaiting adoption at a frame boundary.
  bool _hasPendingAttach = false;
  void *_pendingNativeSurface = nullptr;
  wgpu::Surface _pendingSurface = nullptr;
  NativeSurfaceReleaser _pendingReleaser;
  // Frame state: set by getCurrentTexture, cleared by presentFrame.
  bool _frameInFlight = false;
  bool _acquiredFromSurface = false;
  // Bumped on every acquire, present, configure/reconfigure/unconfigure,
  // adoption, and detach. The deferred blit-present in applyPendingAttach
  // revalidates against it so it never presents a texture that stopped being
  // the surface's current one while the lock was released.
  uint64_t _frameEpoch = 0;
  // device == nullptr means "not configured". _viewFormats owns the storage
  // that _config.viewFormats points at.
  wgpu::SurfaceConfiguration _config;
  std::vector<wgpu::TextureFormat> _viewFormats;
#ifdef __APPLE__
  // What the platform view tagged its layer with, see setLayerColorSpace.
  std::optional<CanvasLayerColorSpace> _layerColorSpace;
#endif
  // Keeps the Dawn instance alive for as long as any canvas exists.
  wgpu::Instance _gpu;
  // Native view size in dp (surfaced as clientWidth/clientHeight on the JS
  // canvas).
  int _width;
  int _height;
  // See the constructor.
  bool _releaseSurfaceOnUnconfigure = false;

#if defined(__ANDROID__)
  // See setFramePresentedCallback(); read under _mutex, called outside it.
  std::function<void()> _framePresented;
#endif
};

class SurfaceRegistry {
public:
  static SurfaceRegistry &getInstance() {
    static SurfaceRegistry instance;
    return instance;
  }

  SurfaceRegistry(const SurfaceRegistry &) = delete;
  SurfaceRegistry &operator=(const SurfaceRegistry &) = delete;

  // The id of a Canvas about to mount. Ids are handed out here, once for the
  // life of the process, rather than counted by each JS runtime from the
  // same start: this registry outlives a reload, and the views of the bundle
  // being replaced are torn down (removeSurfaceInfo) on the UI thread with
  // no ordering against the new bundle's first canvases. An id counted from
  // the same start as its predecessor would let the predecessor's teardown
  // detach and erase the entry of a live canvas.
  int allocateContextId() { return _nextContextId.fetch_add(1); }

  std::shared_ptr<SurfaceInfo> getSurfaceInfo(int id) {
    std::shared_lock<std::shared_mutex> lock(_mutex);
    auto it = _registry.find(id);
    if (it != _registry.end()) {
      return it->second;
    }
    return nullptr;
  }

  // A read must not create or re-register a surface. StrictMode can retire
  // the entry before the native view attaches while its context is still live.
  CanvasStats getCanvasStats(int id) {
    std::shared_ptr<SurfaceInfo> info;
    {
      std::shared_lock<std::shared_mutex> lock(_mutex);
      if (auto it = _registry.find(id); it != _registry.end()) {
        info = it->second;
      } else if (auto retired = _retired.find(id); retired != _retired.end()) {
        info = retired->second.lock();
      }
    }
    return info ? info->getStats() : CanvasStats{};
  }

  void removeSurfaceInfo(int id) {
    std::unique_lock<std::shared_mutex> lock(_mutex);
    _registry.erase(id);
    _retired.erase(id);
  }

  std::shared_ptr<SurfaceInfo>
  getSurfaceInfoOrCreate(int id, wgpu::Instance gpu, int width, int height) {
    std::unique_lock<std::shared_mutex> lock(_mutex);
    return getSurfaceInfoOrCreateLocked(id, gpu, width, height);
  }

  // Find-or-create + attach as one atomic step under the registry lock, so it
  // serializes with removeSurfaceInfoIfDetached: an attach can never land on
  // an entry that a concurrent destroyContext is erasing (it either marks the
  // entry attached before the check, or re-creates the entry after the
  // erase). Lock order is registry -> SurfaceInfo, matching every other path.
  std::shared_ptr<SurfaceInfo> attachSurface(int id, wgpu::Instance gpu,
                                             int width, int height,
                                             void *nativeSurface,
                                             wgpu::Surface surface,
                                             NativeSurfaceReleaser releaser) {
    std::unique_lock<std::shared_mutex> lock(_mutex);
    auto info = getSurfaceInfoOrCreateLocked(id, gpu, width, height);
    info->attachSurface(nativeSurface, std::move(surface), std::move(releaser));
    return info;
  }

  // Erase the entry only if no native surface is attached or pending; the
  // atomic counterpart of attachSurface above (see RNWebGPU::destroyContext
  // for the ownership split this implements). The SurfaceInfo is let go of,
  // not forgotten: for as long as a GPUCanvasContext holds it, the next
  // find-or-create for the id (the native view's attach, or another context)
  // takes it over. React's StrictMode runs the Canvas cleanup once right after
  // mount, before a lagging UI thread attached the surface, and the context
  // the first effect run made stays in use; it would otherwise render into a
  // SurfaceInfo no view ever attaches to.
  void removeSurfaceInfoIfDetached(int id) {
    std::unique_lock<std::shared_mutex> lock(_mutex);
    auto it = _registry.find(id);
    if (it == _registry.end() || it->second->hasNativeSurface()) {
      return;
    }
    pruneRetiredLocked();
    if (it->second.use_count() > 1) {
      // A GPUCanvasContext holds it: keep it reachable for the next
      // find-or-create (see getSurfaceInfoOrCreateLocked).
      _retired[id] = it->second;
    }
    _registry.erase(it);
  }

  // A SurfaceInfo that is not in the registry, for a context presenting to a
  // native window of the caller's (see
  // RNWebGPU::MakeWebGPUCanvasContextFromNativeWindow): the context owns it,
  // no view attaches to it, and it releases its surface on unconfigure (see
  // the SurfaceInfo constructor). It is still tracked for
  // releaseSurfacesForDevice.
  std::shared_ptr<SurfaceInfo>
  makeUnregisteredSurfaceInfo(wgpu::Instance gpu, int width, int height) {
    std::unique_lock<std::shared_mutex> lock(_mutex);
    return makeSurfaceInfoLocked(std::move(gpu), width, height,
                                 /* releaseSurfaceOnUnconfigure = */ true);
  }

  // DAWN_WORKAROUND_DEVICE_DESTROY_BEFORE_SURFACE_RELEASE
  // See SurfaceInfo::releaseSurfaceForDevice. Lock order is registry ->
  // SurfaceInfo, matching every other path.
  void releaseSurfacesForDevice(const wgpu::Device &device) {
    std::vector<std::shared_ptr<SurfaceInfo>> infos;
    {
      // Walking _allSurfaces, not _registry: a GPUCanvasContext keeps its own
      // shared_ptr, so an entry erased by clear() (dev reload) or by
      // removeSurfaceInfo() can still be alive and still hold a swapchain for
      // this device.
      std::unique_lock<std::shared_mutex> lock(_mutex);
      pruneAllSurfacesLocked();
      infos.reserve(_allSurfaces.size());
      for (auto &weak : _allSurfaces) {
        if (auto info = weak.lock()) {
          infos.push_back(std::move(info));
        }
      }
    }
    for (auto &info : infos) {
      info->releaseSurfaceForDevice(device);
    }
  }

  // Drops all entries. Called when the RN instance tears down (dev reload):
  // the canvases of the old bundle never run their JS cleanup, and nothing
  // reaches their ids again (see allocateContextId), so the entries would
  // otherwise stay for the life of the process.
  void clear() {
    std::unique_lock<std::shared_mutex> lock(_mutex);
    _registry.clear();
    _retired.clear();
  }

private:
  SurfaceRegistry() = default;

  std::shared_ptr<SurfaceInfo> getSurfaceInfoOrCreateLocked(int id,
                                                            wgpu::Instance gpu,
                                                            int width,
                                                            int height) {
    auto it = _registry.find(id);
    if (it != _registry.end()) {
      return it->second;
    }
    // A retired entry whose GPUCanvasContext still holds the SurfaceInfo is
    // owned again (see removeSurfaceInfoIfDetached).
    std::shared_ptr<SurfaceInfo> info;
    auto retired = _retired.find(id);
    if (retired != _retired.end()) {
      info = retired->second.lock();
      _retired.erase(retired);
    }
    if (!info) {
      info = makeSurfaceInfoLocked(std::move(gpu), width, height);
    }
    _registry[id] = info;
    return info;
  }

  // Every SurfaceInfo is made here, so releaseSurfacesForDevice reaches it
  // whether or not it is in _registry.
  std::shared_ptr<SurfaceInfo>
  makeSurfaceInfoLocked(wgpu::Instance gpu, int width, int height,
                        bool releaseSurfaceOnUnconfigure = false) {
    auto info = std::make_shared<SurfaceInfo>(std::move(gpu), width, height,
                                              releaseSurfaceOnUnconfigure);
    // DAWN_WORKAROUND_DEVICE_DESTROY_BEFORE_SURFACE_RELEASE
    pruneAllSurfacesLocked();
    _allSurfaces.push_back(info);
    return info;
  }

  void pruneRetiredLocked() {
    for (auto it = _retired.begin(); it != _retired.end();) {
      it = it->second.expired() ? _retired.erase(it) : ++it;
    }
  }

  // DAWN_WORKAROUND_DEVICE_DESTROY_BEFORE_SURFACE_RELEASE
  void pruneAllSurfacesLocked() {
    _allSurfaces.erase(
        std::remove_if(_allSurfaces.begin(), _allSurfaces.end(),
                       [](const std::weak_ptr<SurfaceInfo> &weak) {
                         return weak.expired();
                       }),
        _allSurfaces.end());
  }

  mutable std::shared_mutex _mutex;
  std::atomic<int> _nextContextId{1};
  std::unordered_map<int, std::shared_ptr<SurfaceInfo>> _registry;
  // The entries JS retired while a GPUCanvasContext still held their
  // SurfaceInfo (see removeSurfaceInfoIfDetached). Non-owning; pruned on
  // every retire.
  std::unordered_map<int, std::weak_ptr<SurfaceInfo>> _retired;
  // DAWN_WORKAROUND_DEVICE_DESTROY_BEFORE_SURFACE_RELEASE
  // Every live SurfaceInfo, including the ones no longer in _registry.
  // Non-owning; pruned on insert and on every device destroy.
  std::vector<std::weak_ptr<SurfaceInfo>> _allSurfaces;
};

} // namespace rnwgpu
