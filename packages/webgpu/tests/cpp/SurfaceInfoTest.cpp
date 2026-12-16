#include <gtest/gtest.h>

#include <atomic>
#include <cstdint>
#include <functional>
#include <memory>
#include <thread>
#include <utility>

#include "SurfaceRegistry.h"

// Minimal WebGPU C API stubs for unit-testing SurfaceInfo's synchronization
// without linking the full Dawn binary. Only the surface/instance/texture
// lifecycle hooks touched by SurfaceInfo::attachSurface / detachSurface /
// ~SurfaceInfo are needed.
namespace {

std::function<void(WGPUSurface)> gOnSurfaceRelease;

} // namespace

extern "C" {

void wgpuInstanceAddRef(WGPUInstance) {}
void wgpuInstanceRelease(WGPUInstance) {}

void wgpuSurfaceAddRef(WGPUSurface) {}
void wgpuSurfaceRelease(WGPUSurface surface) {
  if (gOnSurfaceRelease) {
    gOnSurfaceRelease(surface);
  }
}
void wgpuSurfaceConfigure(WGPUSurface, const WGPUSurfaceConfiguration *) {}
void wgpuSurfaceUnconfigure(WGPUSurface) {}
void wgpuSurfaceGetCurrentTexture(WGPUSurface, WGPUSurfaceTexture *) {}
WGPUStatus wgpuSurfacePresent(WGPUSurface) { return WGPUStatus_Success; }

void wgpuDeviceAddRef(WGPUDevice) {}
void wgpuDeviceRelease(WGPUDevice) {}
WGPUTexture wgpuDeviceCreateTexture(WGPUDevice, const WGPUTextureDescriptor *) {
  return nullptr;
}
WGPUCommandEncoder wgpuDeviceCreateCommandEncoder(
    WGPUDevice, const WGPUCommandEncoderDescriptor *) {
  return nullptr;
}
WGPUQueue wgpuDeviceGetQueue(WGPUDevice) { return nullptr; }

void wgpuTextureAddRef(WGPUTexture) {}
void wgpuTextureRelease(WGPUTexture) {}
uint32_t wgpuTextureGetWidth(WGPUTexture) { return 0; }
uint32_t wgpuTextureGetHeight(WGPUTexture) { return 0; }

void wgpuCommandEncoderAddRef(WGPUCommandEncoder) {}
void wgpuCommandEncoderRelease(WGPUCommandEncoder) {}
void wgpuCommandEncoderCopyTextureToTexture(WGPUCommandEncoder,
                                            const WGPUTexelCopyTextureInfo *,
                                            const WGPUTexelCopyTextureInfo *,
                                            const WGPUExtent3D *) {}
WGPUCommandBuffer wgpuCommandEncoderFinish(
    WGPUCommandEncoder, const WGPUCommandBufferDescriptor *) {
  return nullptr;
}

void wgpuCommandBufferAddRef(WGPUCommandBuffer) {}
void wgpuCommandBufferRelease(WGPUCommandBuffer) {}

void wgpuQueueAddRef(WGPUQueue) {}
void wgpuQueueRelease(WGPUQueue) {}
void wgpuQueueSubmit(WGPUQueue, size_t, const WGPUCommandBuffer *) {}

} // extern "C"

namespace rnwgpu {
wgpu::Surface WebGPURuntime::makeSurface(const wgpu::Instance &, void *) {
  return nullptr;
}
} // namespace rnwgpu

namespace {

TEST(SurfaceInfoTest, WithSurfaceLockSerializesCreateViewAndDetach) {
  auto info = std::make_shared<rnwgpu::SurfaceInfo>(nullptr, 256, 256);

  // Mirrors Dawn's TextureBase::mTextureViewCache (std::unique_ptr<LRUCache>):
  // SwapChain::DetachFromSurfaceImpl() -> mTexture->APIDestroy() resets it on
  // the UI thread during SurfaceInfo::detach(), while GPUTexture::createView()
  // reads and mutates it on the JS or worklet thread.
  auto viewCache = std::make_unique<int>(0);
  std::atomic<int> inCreateView{0};
  std::atomic<int> overlapCount{0};
  std::atomic<bool> stop{false};

  gOnSurfaceRelease = [&](WGPUSurface) {
    if (inCreateView.load(std::memory_order_acquire) != 0) {
      overlapCount.fetch_add(1, std::memory_order_relaxed);
    }
    // Reset and re-arm the simulated view cache under SurfaceInfo::_mutex.
    viewCache.reset();
    viewCache = std::make_unique<int>(1);
  };

  std::thread renderThread([&]() {
    while (!stop.load(std::memory_order_relaxed)) {
      info->withSurfaceLock([&]() {
        inCreateView.fetch_add(1, std::memory_order_acq_rel);
        if (viewCache) {
          *viewCache += 1;
        }
        inCreateView.fetch_sub(1, std::memory_order_acq_rel);
      });
    }
  });

  auto fakeSurface = reinterpret_cast<WGPUSurface>(0x1);
  auto fakeWindow = reinterpret_cast<void *>(0x2);

  for (int i = 0; i < 10000; ++i) {
    info->attachSurface(fakeWindow, wgpu::Surface::Acquire(fakeSurface),
                        [](void *) {});
    info->applyPendingAttach(/* supersedeInFlightFrame = */ true);
    info->detachSurface();
  }

  stop.store(true, std::memory_order_relaxed);
  renderThread.join();
  gOnSurfaceRelease = nullptr;

  EXPECT_EQ(overlapCount.load(), 0);
}

TEST(SurfaceInfoTest, WithSurfaceLockForwardsReturnValue) {
  rnwgpu::SurfaceInfo info(nullptr, 128, 128);
  const int value = info.withSurfaceLock([]() { return 42; });
  EXPECT_EQ(value, 42);
}

} // namespace
