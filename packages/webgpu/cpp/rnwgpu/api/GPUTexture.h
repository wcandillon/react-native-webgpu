#pragma once

#include <algorithm>
#include <memory>
#include <shared_mutex>
#include <string>
#include <utility>

#include "Unions.h"

#include "NativeObject.h"

#include "webgpu/webgpu_cpp.h"

#include "GPUTextureView.h"
#include "GPUTextureViewDescriptor.h"

namespace rnwgpu {

namespace jsi = facebook::jsi;

namespace native_frame {
struct SharedTextureOrigin;
} // namespace native_frame

class GPUTexture : public NativeObject<GPUTexture> {
public:
  static constexpr const char *CLASS_NAME = "GPUTexture";

  explicit GPUTexture(wgpu::Texture instance, std::string label,
                      bool reportsMemoryPressure = true,
                      std::shared_ptr<std::shared_mutex> surfaceMutex = nullptr)
      : NativeObject(CLASS_NAME), _instance(instance), _label(label),
        _reportsMemoryPressure(reportsMemoryPressure),
        _surfaceMutex(std::move(surfaceMutex)) {}

public:
  std::string getBrand() { return CLASS_NAME; }

  std::shared_ptr<GPUTextureView> createView(
      std::optional<std::shared_ptr<GPUTextureViewDescriptor>> descriptor);
  void destroy();

  uint32_t getWidth();
  uint32_t getHeight();
  uint32_t getDepthOrArrayLayers();
  uint32_t getMipLevelCount();
  uint32_t getSampleCount();
  wgpu::TextureDimension getDimension();
  wgpu::TextureFormat getFormat();
  double getUsage();

  // Non-spec RN extension: the raw WGPUTexture handle as a BigInt, for
  // pointer-based interop (e.g. Skia's Image.MakeImageFromNativeTexture).
  // Borrowed: this GPUTexture keeps ownership; the consumer must retain the
  // JS object (or AddRef natively) for as long as it uses the pointer.
  void *getNativePointer() { return _instance.Get(); }

  std::string getLabel() { return _label; }
  void setLabel(const std::string &label) {
    _label = label;
    _instance.SetLabel(_label.c_str());
  }

  static void definePrototype(jsi::Runtime &runtime, jsi::Object &prototype) {
    installGetter(runtime, prototype, "__brand", &GPUTexture::getBrand);
    installGetter(runtime, prototype, "nativePointer",
                  &GPUTexture::getNativePointer);
    installMethod(runtime, prototype, "createView", &GPUTexture::createView);
    installMethod(runtime, prototype, "destroy", &GPUTexture::destroy);
    installGetter(runtime, prototype, "width", &GPUTexture::getWidth);
    installGetter(runtime, prototype, "height", &GPUTexture::getHeight);
    installGetter(runtime, prototype, "depthOrArrayLayers",
                  &GPUTexture::getDepthOrArrayLayers);
    installGetter(runtime, prototype, "mipLevelCount",
                  &GPUTexture::getMipLevelCount);
    installGetter(runtime, prototype, "sampleCount",
                  &GPUTexture::getSampleCount);
    installGetter(runtime, prototype, "dimension", &GPUTexture::getDimension);
    installGetter(runtime, prototype, "format", &GPUTexture::getFormat);
    installGetter(runtime, prototype, "usage", &GPUTexture::getUsage);
    installGetterSetter(runtime, prototype, "label", &GPUTexture::getLabel,
                        &GPUTexture::setLabel);
  }

  inline const wgpu::Texture get() { return _instance; }

  const std::shared_ptr<std::shared_mutex> &surfaceMutex() const {
    return _surfaceMutex;
  }

  wgpu::TextureView
  createNativeView(const wgpu::TextureViewDescriptor *descriptor) const;

  // Set on a texture created by GPUSharedTextureMemory.createTexture(): the
  // import it aliases, which importExternalTexture({ source: texture }) needs
  // to sample a YUV buffer. Null for every other texture.
  void setSharedTextureOrigin(
      std::shared_ptr<native_frame::SharedTextureOrigin> origin) {
    _sharedTextureOrigin = std::move(origin);
  }
  const std::shared_ptr<native_frame::SharedTextureOrigin> &
  sharedTextureOrigin() const {
    return _sharedTextureOrigin;
  }

  size_t getMemoryPressure() override {
    if (!_reportsMemoryPressure) {
      return sizeof(GPUTexture);
    }
    // Calculate approximate memory usage based on texture properties
    uint32_t width = getWidth();
    uint32_t height = getHeight();
    uint32_t depthOrArrayLayers = getDepthOrArrayLayers();
    uint32_t mipLevelCount = getMipLevelCount();
    uint32_t sampleCount = getSampleCount();

    // Estimate bytes per pixel based on format
    // This is a simplified estimate - actual values depend on the specific
    // format
    size_t bytesPerPixel = 4; // Default to RGBA8 format
    wgpu::TextureFormat format = getFormat();
    switch (format) {
    case wgpu::TextureFormat::R8Unorm:
    case wgpu::TextureFormat::R8Snorm:
    case wgpu::TextureFormat::R8Uint:
    case wgpu::TextureFormat::R8Sint:
    case wgpu::TextureFormat::Stencil8:
      bytesPerPixel = 1;
      break;
    case wgpu::TextureFormat::R16Unorm:
    case wgpu::TextureFormat::R16Snorm:
    case wgpu::TextureFormat::R16Uint:
    case wgpu::TextureFormat::R16Sint:
    case wgpu::TextureFormat::R16Float:
    case wgpu::TextureFormat::RG8Unorm:
    case wgpu::TextureFormat::RG8Snorm:
    case wgpu::TextureFormat::RG8Uint:
    case wgpu::TextureFormat::RG8Sint:
    case wgpu::TextureFormat::Depth16Unorm:
      bytesPerPixel = 2;
      break;
    case wgpu::TextureFormat::RGBA8Unorm:
    case wgpu::TextureFormat::RGBA8UnormSrgb:
    case wgpu::TextureFormat::RGBA8Snorm:
    case wgpu::TextureFormat::RGBA8Uint:
    case wgpu::TextureFormat::RGBA8Sint:
    case wgpu::TextureFormat::BGRA8Unorm:
    case wgpu::TextureFormat::BGRA8UnormSrgb:
    case wgpu::TextureFormat::RGB10A2Unorm:
    case wgpu::TextureFormat::R32Float:
    case wgpu::TextureFormat::R32Uint:
    case wgpu::TextureFormat::R32Sint:
    case wgpu::TextureFormat::RG16Unorm:
    case wgpu::TextureFormat::RG16Snorm:
    case wgpu::TextureFormat::RG16Uint:
    case wgpu::TextureFormat::RG16Sint:
    case wgpu::TextureFormat::RG16Float:
    case wgpu::TextureFormat::Depth24Plus:
    case wgpu::TextureFormat::Depth24PlusStencil8:
    case wgpu::TextureFormat::Depth32Float:
      bytesPerPixel = 4;
      break;
    case wgpu::TextureFormat::RG32Float:
    case wgpu::TextureFormat::RG32Uint:
    case wgpu::TextureFormat::RG32Sint:
    case wgpu::TextureFormat::RGBA16Unorm:
    case wgpu::TextureFormat::RGBA16Snorm:
    case wgpu::TextureFormat::RGBA16Uint:
    case wgpu::TextureFormat::RGBA16Sint:
    case wgpu::TextureFormat::RGBA16Float:
    case wgpu::TextureFormat::Depth32FloatStencil8:
      bytesPerPixel = 8;
      break;
    case wgpu::TextureFormat::RGBA32Float:
    case wgpu::TextureFormat::RGBA32Uint:
    case wgpu::TextureFormat::RGBA32Sint:
      bytesPerPixel = 16;
      break;
    default:
      bytesPerPixel = 4; // Safe default
      break;
    }

    // Calculate total memory for all mip levels
    size_t totalMemory = 0;
    for (uint32_t mip = 0; mip < mipLevelCount; ++mip) {
      uint32_t mipWidth = std::max(1u, width >> mip);
      uint32_t mipHeight = std::max(1u, height >> mip);
      totalMemory += static_cast<size_t>(mipWidth) * mipHeight *
                     depthOrArrayLayers * bytesPerPixel * sampleCount;
    }

    return totalMemory;
  }

private:
  wgpu::Texture _instance;
  std::string _label;
  bool _reportsMemoryPressure = true;
  std::shared_ptr<std::shared_mutex> _surfaceMutex;
  std::shared_ptr<native_frame::SharedTextureOrigin> _sharedTextureOrigin;
};

} // namespace rnwgpu
