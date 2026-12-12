#pragma once

#include <memory>
#include <optional>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

#include "Unions.h"

#include "NativeObject.h"

#include "Convertors.h"

#include "webgpu/webgpu_cpp.h"

namespace rnwgpu {

namespace jsi = facebook::jsi;

class GPUAdapterInfo : public NativeObject<GPUAdapterInfo> {
public:
  static constexpr const char *CLASS_NAME = "GPUAdapterInfo";

  // A heap of the adapter's memory: its size in bytes and what it is, as the
  // bits of Chromium's GPUHeapProperty (DEVICE_LOCAL = 1, HOST_VISIBLE = 2,
  // HOST_COHERENT = 4, HOST_UNCACHED = 8, HOST_CACHED = 16), which are Dawn's
  // own (wgpu::HeapProperty).
  struct MemoryHeap {
    uint64_t size;
    uint32_t properties;
  };

  explicit GPUAdapterInfo(wgpu::AdapterInfo &info)
      : NativeObject(CLASS_NAME), _vendor(info.vendor),
        _architecture(info.architecture), _device(info.device),
        _description(info.description),
        _isFallbackAdapter(info.adapterType == wgpu::AdapterType::CPU),
        _subgroupMinSize(info.subgroupMinSize),
        _subgroupMaxSize(info.subgroupMaxSize),
        _backend(backendName(info.backendType)),
        _type(typeName(info.adapterType)) {}

  // The info of `adapter`, with what Dawn only tells when asked for it by
  // name: the version of the Vulkan driver and the memory heaps. Each is a
  // struct chained to the info, which Dawn refuses (GetInfo fails) on an
  // adapter without the matching feature, so it is chained only where the
  // adapter has it: the driver version on Vulkan, the heaps on Vulkan and on
  // macOS. Throws when Dawn cannot tell.
  static std::shared_ptr<GPUAdapterInfo>
  fromAdapter(const wgpu::Adapter &adapter) {
    wgpu::AdapterInfo info = {};
    wgpu::AdapterPropertiesVk vk = {};
    wgpu::AdapterPropertiesMemoryHeaps heaps = {};
    wgpu::ChainedStructOut **next = &info.nextInChain;
    const bool hasVk =
        adapter.HasFeature(wgpu::FeatureName::AdapterPropertiesVk);
    if (hasVk) {
      *next = &vk;
      next = &vk.nextInChain;
    }
    const bool hasHeaps =
        adapter.HasFeature(wgpu::FeatureName::AdapterPropertiesMemoryHeaps);
    if (hasHeaps) {
      *next = &heaps;
      next = &heaps.nextInChain;
    }
    if (adapter.GetInfo(&info) != wgpu::Status::Success) {
      throw std::runtime_error("failed to get the adapter's info");
    }
    auto result = std::make_shared<GPUAdapterInfo>(info);
    if (hasVk) {
      result->_vkDriverVersion = vk.driverVersion;
    }
    if (hasHeaps && heaps.heapInfo != nullptr) {
      result->_memoryHeaps.reserve(heaps.heapCount);
      for (size_t i = 0; i < heaps.heapCount; i++) {
        const auto &heap = heaps.heapInfo[i];
        result->_memoryHeaps.push_back(
            {heap.size, static_cast<uint32_t>(heap.properties)});
      }
    }
    return result;
  }

public:
  std::string getBrand() { return CLASS_NAME; }

  std::string getVendor() { return _vendor; }
  std::string getArchitecture() { return _architecture; }
  std::string getDevice() { return _device; }
  std::string getDescription() { return _description; }
  bool getIsFallbackAdapter() { return _isFallbackAdapter; }
  uint32_t getSubgroupMinSize() { return _subgroupMinSize; }
  uint32_t getSubgroupMaxSize() { return _subgroupMaxSize; }
  std::string getBackend() { return _backend; }
  std::string getType() { return _type; }

  // A number, or null on a backend that is not Vulkan.
  jsi::Value getVkDriverVersion(jsi::Runtime &runtime) {
    if (!_vkDriverVersion.has_value()) {
      return jsi::Value::null();
    }
    return jsi::Value(static_cast<double>(*_vkDriverVersion));
  }

  // A new array of { size, properties } on each read; empty where Dawn does
  // not tell (iOS).
  jsi::Value getMemoryHeaps(jsi::Runtime &runtime) {
    jsi::Array heaps(runtime, _memoryHeaps.size());
    for (size_t i = 0; i < _memoryHeaps.size(); i++) {
      jsi::Object heap(runtime);
      heap.setProperty(runtime, "size",
                       static_cast<double>(_memoryHeaps[i].size));
      heap.setProperty(runtime, "properties",
                       static_cast<double>(_memoryHeaps[i].properties));
      heaps.setValueAtIndex(runtime, i, heap);
    }
    return heaps;
  }

  static void definePrototype(jsi::Runtime &runtime, jsi::Object &prototype) {
    installGetter(runtime, prototype, "__brand", &GPUAdapterInfo::getBrand);
    installGetter(runtime, prototype, "vendor", &GPUAdapterInfo::getVendor);
    installGetter(runtime, prototype, "architecture",
                  &GPUAdapterInfo::getArchitecture);
    installGetter(runtime, prototype, "device", &GPUAdapterInfo::getDevice);
    installGetter(runtime, prototype, "description",
                  &GPUAdapterInfo::getDescription);
    installGetter(runtime, prototype, "isFallbackAdapter",
                  &GPUAdapterInfo::getIsFallbackAdapter);
    installGetter(runtime, prototype, "subgroupMinSize",
                  &GPUAdapterInfo::getSubgroupMinSize);
    installGetter(runtime, prototype, "subgroupMaxSize",
                  &GPUAdapterInfo::getSubgroupMaxSize);
    // Not in the spec: the attributes Chromium adds to GPUAdapterInfo under
    // its "WebGPU Developer Features" flag, with its names and its values
    // (third_party/blink/renderer/modules/webgpu/gpu_adapter_info.idl).
    installGetter(runtime, prototype, "backend", &GPUAdapterInfo::getBackend);
    installGetter(runtime, prototype, "type", &GPUAdapterInfo::getType);
    installGetter(runtime, prototype, "vkDriverVersion",
                  &GPUAdapterInfo::getVkDriverVersion);
    installGetter(runtime, prototype, "memoryHeaps",
                  &GPUAdapterInfo::getMemoryHeaps);
  }

private:
  // The names Chromium gives the backends and the adapter types (FromDawnEnum
  // in third_party/blink/renderer/modules/webgpu/dawn_enum_conversions.cc).
  static const char *backendName(wgpu::BackendType backend) {
    switch (backend) {
    case wgpu::BackendType::Null:
      return "null";
    case wgpu::BackendType::WebGPU:
      return "WebGPU";
    case wgpu::BackendType::D3D11:
      return "D3D11";
    case wgpu::BackendType::D3D12:
      return "D3D12";
    case wgpu::BackendType::Metal:
      return "metal";
    case wgpu::BackendType::Vulkan:
      return "vulkan";
    case wgpu::BackendType::OpenGL:
      return "openGL";
    case wgpu::BackendType::OpenGLES:
      return "openGLES";
    default:
      return "";
    }
  }

  static const char *typeName(wgpu::AdapterType type) {
    switch (type) {
    case wgpu::AdapterType::DiscreteGPU:
      return "discrete GPU";
    case wgpu::AdapterType::IntegratedGPU:
      return "integrated GPU";
    case wgpu::AdapterType::CPU:
      return "CPU";
    default:
      return "unknown";
    }
  }

  std::string _vendor;
  std::string _architecture;
  std::string _device;
  std::string _description;
  bool _isFallbackAdapter;
  uint32_t _subgroupMinSize;
  uint32_t _subgroupMaxSize;
  std::string _backend;
  std::string _type;
  std::optional<uint32_t> _vkDriverVersion;
  std::vector<MemoryHeap> _memoryHeaps;
};

} // namespace rnwgpu
