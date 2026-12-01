#include "GPUBuffer.h"

#include <cstring>
#include <memory>
#include <utility>

#include "Convertors.h"

namespace rnwgpu {

std::shared_ptr<ArrayBuffer>
GPUBuffer::getMappedRange(std::optional<size_t> o, std::optional<size_t> size) {
  auto offset = o.value_or(0);
  uint64_t s = size.has_value() ? size.value() : (_instance.GetSize() - offset);

  uint64_t start = offset;
  uint64_t end = offset + s;

  std::lock_guard<std::mutex> lock(_mappingsMutex);
  // Each range gets its own shadow copy, so overlapping ranges would write
  // conflicting data back on unmap(). The spec forbids them anyway.
  for (auto &mapping : _mappings) {
    if (mapping.Intersects(start, end)) {
      throw std::runtime_error(
          "OperationError: getMappedRange() overlaps a range that is already "
          "mapped");
    }
  }

  auto *ptr =
      (_instance.GetUsage() & wgpu::BufferUsage::MapWrite)
          ? _instance.GetMappedRange(offset, s)
          : const_cast<void *>(_instance.GetConstMappedRange(offset, s));
  if (!ptr) {
    throw std::runtime_error("Failed to get getMappedRange");
  }

  // Hand JS a copy rather than Dawn's pointer. JSI cannot detach an
  // ArrayBuffer, so the JS view stays usable after unmap()/destroy(), when
  // Dawn's pointer is either GPU-owned or freed. The copy is written back in
  // unmap().
  auto array_buffer = std::make_shared<OwnedArrayBuffer>(s);
  memcpy(array_buffer->data(), ptr, s);
  _mappings.push_back(Mapping{start, end, array_buffer});
  return array_buffer;
}

void GPUBuffer::flushMappings() {
  for (auto &mapping : _mappings) {
    // Ask Dawn again rather than keeping the pointer from getMappedRange():
    // it returns null if the buffer is no longer mapped (e.g. the device was
    // destroyed) or is mapped for reading, in which case there is nothing to
    // write back.
    auto *ptr =
        _instance.GetMappedRange(mapping.start, mapping.end - mapping.start);
    if (ptr) {
      memcpy(ptr, mapping.buffer->data(), mapping.end - mapping.start);
    }
  }
}

void GPUBuffer::destroy() {
  {
    // destroy() discards the mapped data, nothing to write back.
    std::lock_guard<std::mutex> lock(_mappingsMutex);
    _mappings.clear();
  }
  _instance.Destroy();
}

async::AsyncTaskHandle GPUBuffer::mapAsync(jsi::Runtime &runtime,
                                           uint64_t modeIn,
                                           std::optional<uint64_t> offset,
                                           std::optional<uint64_t> size) {
  Convertor conv;
  wgpu::MapMode mode;
  if (!conv(mode, modeIn)) {
    throw std::runtime_error("Couldn't get MapMode");
  }
  uint64_t rangeSize = size.has_value()
                           ? size.value()
                           : (_instance.GetSize() - offset.value_or(0));
  auto bufferHandle = _instance;
  uint64_t resolvedOffset = offset.value_or(0);

  // Post to the CALLING runtime's context, not the one captured at buffer
  // creation (_async): the buffer may have been created on another runtime and
  // boxed across (e.g. device created on the main JS runtime, mapAsync called
  // The returned Promise lives on the calling runtime, so it
  // must be settled from that runtime's own thread, which its context knows
  // how to reach (see RuntimeContext).
  auto context =
      async::RuntimeContext::getOrCreate(runtime, _async->instance());
  return context->postTask(
      [bufferHandle, mode, resolvedOffset,
       rangeSize](const async::AsyncTaskHandle::ResolveFunction &resolve,
                  const async::AsyncTaskHandle::RejectFunction &reject) {
        return bufferHandle.MapAsync(
            mode, resolvedOffset, rangeSize,
            wgpu::CallbackMode::AllowSpontaneous,
            [resolve, reject](wgpu::MapAsyncStatus status,
                              wgpu::StringView message) {
              switch (status) {
              case wgpu::MapAsyncStatus::Success:
                resolve(nullptr);
                break;
              case wgpu::MapAsyncStatus::CallbackCancelled:
                reject("MapAsyncStatus::CallbackCancelled");
                break;
              case wgpu::MapAsyncStatus::Error:
                reject("MapAsyncStatus::Error");
                break;
              case wgpu::MapAsyncStatus::Aborted:
                reject("MapAsyncStatus::Aborted");
                break;
              default:
                reject("MapAsyncStatus: " +
                       std::to_string(static_cast<int>(status)));
                break;
              }
            });
      },
      _ticker);
}

void GPUBuffer::unmap() {
  std::lock_guard<std::mutex> lock(_mappingsMutex);
  flushMappings();
  _mappings.clear();
  _instance.Unmap();
}

uint64_t GPUBuffer::getSize() { return _instance.GetSize(); }

double GPUBuffer::getUsage() {
  return static_cast<double>(_instance.GetUsage());
}

wgpu::BufferMapState GPUBuffer::getMapState() {
  return _instance.GetMapState();
}

} // namespace rnwgpu
