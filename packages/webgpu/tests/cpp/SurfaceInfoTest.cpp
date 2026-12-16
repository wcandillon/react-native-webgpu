#include <gtest/gtest.h>

#include <atomic>
#include <cstdint>
#include <functional>
#include <memory>
#include <mutex>
#include <shared_mutex>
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

TEST(SurfaceInfoTest, SurfaceMutexSerializesCreateViewAndDetach) {
  auto info = std::make_shared<rnwgpu::SurfaceInfo>(nullptr, 256, 256);
  auto mutex = info->surfaceMutex();
  ASSERT_NE(mutex, nullptr);

  // Mirrors Dawn's TextureBase::mTextureViewCache (std::unique_ptr<LRUCache>):
  // SwapChain::DetachFromSurfaceImpl() -> mTexture->APIDestroy() resets it on
  // the UI thread during SurfaceInfo::detach(), while GPUTexture::createView()
  // and VideoFrameBlit::copy() mutate it on the JS or worklet thread.
  auto viewCache = std::make_unique<int>(0);
  std::atomic<int> inCreateView{0};
  std::atomic<int> createViewCalls{0};
  std::atomic<int> releaseCalls{0};
  std::atomic<int> overlapCount{0};
  std::atomic<bool> renderReady{false};
  std::atomic<bool> stop{false};

  gOnSurfaceRelease = [&](WGPUSurface) {
    releaseCalls.fetch_add(1, std::memory_order_relaxed);
    if (inCreateView.load(std::memory_order_acquire) != 0) {
      overlapCount.fetch_add(1, std::memory_order_relaxed);
    }
    viewCache.reset();
    viewCache = std::make_unique<int>(1);
  };

  std::thread renderThread([&]() {
    renderReady.store(true, std::memory_order_release);
    while (!stop.load(std::memory_order_relaxed)) {
      std::unique_lock<std::shared_mutex> lock(*mutex);
      inCreateView.fetch_add(1, std::memory_order_acq_rel);
      createViewCalls.fetch_add(1, std::memory_order_relaxed);
      if (viewCache) {
        *viewCache += 1;
      }
      inCreateView.fetch_sub(1, std::memory_order_acq_rel);
    }
  });

  while (!renderReady.load(std::memory_order_acquire)) {
    std::this_thread::yield();
  }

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

  EXPECT_GT(createViewCalls.load(), 0);
  EXPECT_EQ(releaseCalls.load(), 10000);
  EXPECT_EQ(overlapCount.load(), 0);
}

TEST(SurfaceInfoTest, SurfaceMutexSerializesCreateViewAndDestructor) {
  std::atomic<int> inCreateView{0};
  std::atomic<int> createViewCalls{0};
  std::atomic<int> releaseCalls{0};
  std::atomic<int> overlapCount{0};

  auto fakeSurface = reinterpret_cast<WGPUSurface>(0x1);
  auto fakeWindow = reinterpret_cast<void *>(0x2);

  for (int i = 0; i < 2000; ++i) {
    auto info = std::make_shared<rnwgpu::SurfaceInfo>(nullptr, 256, 256);
    auto mutex = info->surfaceMutex();
    info->attachSurface(fakeWindow, wgpu::Surface::Acquire(fakeSurface),
                        [](void *) {});
    info->applyPendingAttach(/* supersedeInFlightFrame = */ true);

    std::atomic<bool> renderReady{false};
    std::atomic<bool> stop{false};

    gOnSurfaceRelease = [&](WGPUSurface) {
      releaseCalls.fetch_add(1, std::memory_order_relaxed);
      if (inCreateView.load(std::memory_order_acquire) != 0) {
        overlapCount.fetch_add(1, std::memory_order_relaxed);
      }
    };

    std::thread renderThread([&]() {
      renderReady.store(true, std::memory_order_release);
      while (!stop.load(std::memory_order_relaxed)) {
        std::unique_lock<std::shared_mutex> lock(*mutex);
        inCreateView.fetch_add(1, std::memory_order_acq_rel);
        createViewCalls.fetch_add(1, std::memory_order_relaxed);
        inCreateView.fetch_sub(1, std::memory_order_acq_rel);
      }
    });

    while (!renderReady.load(std::memory_order_acquire)) {
      std::this_thread::yield();
    }

    // Drop the last strong reference to SurfaceInfo while the render thread is
    // holding the shared surfaceMutex (as a retained GPUTexture does).
    info.reset();

    stop.store(true, std::memory_order_relaxed);
    renderThread.join();
  }
  gOnSurfaceRelease = nullptr;

  EXPECT_GT(createViewCalls.load(), 0);
  EXPECT_EQ(releaseCalls.load(), 2000);
  EXPECT_EQ(overlapCount.load(), 0);
}

} // namespace
