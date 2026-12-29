#include "GPUBuffer.h"

#include <cstring>
#include <memory>
#include <string>
#include <utility>

#include "Convertors.h"

namespace rnwgpu {

std::shared_ptr<ArrayBuffer>
GPUBuffer::getMappedRange(std::optional<size_t> o, std::optional<size_t> size) {
  std::lock_guard<std::mutex> lock(_mappingsMutex);
  if (isMapPending()) {
    throw NamedError(
        "OperationError",
        "GPUBuffer.getMappedRange(): the promise of mapAsync() has not "
        "resolved yet");
  }
  const size_t offset = o.value_or(0);
  const uint64_t bufferSize = _instance.GetSize();
  // The rest of the buffer when no size is given.
  const size_t length =
      size.has_value()
          ? size.value()
          : static_cast<size_t>(offset < bufferSize ? bufferSize - offset : 0);

  // Dawn validates the range. The const pointer is there for every kind of
  // mapping; asking for the writable one of a read mapping logs an error.
  const void *mapped = _instance.GetConstMappedRange(offset, length);
  if (mapped == nullptr) {
    throw NamedError(
        "OperationError",
        "GPUBuffer.getMappedRange(): the buffer is not mapped, or the range is "
        "not within the mapped one (its offset must be a multiple of 8 and its "
        "size a multiple of 4)");
  }

  // Dawn accepted the range, so it lies within the buffer and cannot wrap.
  const uint64_t start = offset;
  const uint64_t end = start + length;
  for (const auto &mapping : _mappings) {
    if (mapping.intersects(start, end)) {
      throw NamedError(
          "OperationError",
          "GPUBuffer.getMappedRange(): the range overlaps one that "
          "getMappedRange() already returned for this mapping");
    }
  }

  // See Mapping: script gets memory of our own, never Dawn's.
  std::shared_ptr<ArrayBuffer> block;
  if (_writable) {
    // At creation the buffer holds zeroes, and so does a new block.
    block = ArrayBuffer::allocate(length, _mappedAtCreation);
  } else {
    if (_readBlock == nullptr) {
      _readBlock =
          ArrayBuffer::allocate(static_cast<size_t>(bufferSize), false);
    }
    if (_readBlock != nullptr) {
      block = ArrayBuffer::slice(_readBlock, offset, length);
    }
  }
  if (block == nullptr) {
    throw NamedError(
        "RangeError",
        "GPUBuffer.getMappedRange(): could not allocate the mapped range");
  }
  if (!_mappedAtCreation && length > 0) {
    std::memcpy(block->data(), mapped, length);
  }
  _mappings.push_back(Mapping{start, end, block});
  return block;
}

void GPUBuffer::destroy() {
  std::lock_guard<std::mutex> lock(_mappingsMutex);
  abortPendingMap();
  // Nothing is written back to a buffer that is going away. The views keep
  // their blocks.
  _mappings.clear();
  _readBlock.reset();
  _mappedAtCreation = false;
  _writable = false;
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

  std::shared_ptr<PendingMap> pending;
  {
    // Dawn does not say which kind of mapping a buffer is in. A buffer can
    // only become mapped from the unmapped state: a call made in any other
    // state is refused and leaves the mapping as it is.
    std::lock_guard<std::mutex> lock(_mappingsMutex);
    if (_instance.GetMapState() == wgpu::BufferMapState::Unmapped) {
      _writable = mode == wgpu::MapMode::Write;
      pending = std::make_shared<PendingMap>();
      _pendingMap = pending;
    }
  }

  // Post to the CALLING runtime's context, not the one captured at buffer
  // creation (_async): the buffer may have been created on another runtime and
  // boxed across (e.g. device created on the main JS runtime, mapAsync called
  // The returned Promise lives on the calling runtime, so it
  // must be settled from that runtime's own thread, which its context knows
  // how to reach (see RuntimeContext).
  auto context =
      async::RuntimeContext::getOrCreate(runtime, _async->instance());
  return context->postTask(
      [bufferHandle, mode, resolvedOffset, rangeSize,
       pending](const async::AsyncTaskHandle::ResolveFunction &resolve,
                const async::AsyncTaskHandle::RejectFunction &reject) {
        return bufferHandle.MapAsync(
            mode, resolvedOffset, rangeSize,
            wgpu::CallbackMode::AllowSpontaneous,
            [resolve, reject, pending](wgpu::MapAsyncStatus status,
                                       wgpu::StringView message) {
              if (status == wgpu::MapAsyncStatus::Success) {
                // Runs on the thread of the runtime, right before the promise
                // resolves.
                resolve([pending](jsi::Runtime & /*runtime*/) -> jsi::Value {
                  if (pending != nullptr &&
                      !pending->finish(PendingMap::State::Settled)) {
                    throw NamedError("AbortError",
                                     "GPUBuffer.mapAsync(): the buffer was "
                                     "unmapped or destroyed before the "
                                     "promise resolved");
                  }
                  return jsi::Value::undefined();
                });
                return;
              }
              if (pending != nullptr) {
                pending->finish(PendingMap::State::Settled);
              }
              const bool aborted =
                  status == wgpu::MapAsyncStatus::Aborted ||
                  status == wgpu::MapAsyncStatus::CallbackCancelled;
              reject(NamedError(aborted ? "AbortError" : "OperationError",
                                message.length
                                    ? std::string(message.data, message.length)
                                    : "GPUBuffer.mapAsync() failed"));
            });
      },
      _ticker);
}

void GPUBuffer::unmap() {
  std::lock_guard<std::mutex> lock(_mappingsMutex);
  abortPendingMap();
  if (_writable) {
    for (const auto &mapping : _mappings) {
      const size_t length = static_cast<size_t>(mapping.end - mapping.start);
      if (length == 0) {
        continue;
      }
      // Asked for now rather than remembered: Dawn has no pointer left once
      // the mapping is gone behind our back (its device was destroyed, say),
      // and then there is nowhere to write.
      void *target = _instance.GetMappedRange(mapping.start, length);
      if (target != nullptr) {
        std::memcpy(target, mapping.block->data(), length);
      }
    }
  }
  _mappings.clear();
  _mappedAtCreation = false;
  _writable = false;
  _instance.Unmap();
}

uint64_t GPUBuffer::getSize() { return _instance.GetSize(); }

double GPUBuffer::getUsage() {
  return static_cast<double>(_instance.GetUsage());
}

wgpu::BufferMapState GPUBuffer::getMapState() {
  std::lock_guard<std::mutex> lock(_mappingsMutex);
  if (isMapPending()) {
    return wgpu::BufferMapState::Pending;
  }
  return _instance.GetMapState();
}

} // namespace rnwgpu
