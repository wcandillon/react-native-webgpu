#pragma once

#include <atomic>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <utility>
#include <vector>

#include "Unions.h"

#include "NativeObject.h"

#include "rnwgpu/async/AsyncTaskHandle.h"
#include "rnwgpu/async/DeviceTicker.h"
#include "rnwgpu/async/RuntimeContext.h"

#include "webgpu/webgpu_cpp.h"

#include "ArrayBuffer.h"

namespace rnwgpu {

namespace jsi = facebook::jsi;

class GPUBuffer : public NativeObject<GPUBuffer> {
public:
  static constexpr const char *CLASS_NAME = "GPUBuffer";

  explicit GPUBuffer(wgpu::Buffer instance,
                     std::shared_ptr<async::RuntimeContext> async,
                     std::shared_ptr<async::DeviceTicker> ticker,
                     std::string label, bool mappedAtCreation)
      : NativeObject(CLASS_NAME), _instance(instance), _async(async),
        _ticker(std::move(ticker)), _label(label),
        _mappedAtCreation(mappedAtCreation), _writable(mappedAtCreation) {}

public:
  std::string getBrand() { return CLASS_NAME; }

  // The promise settles on the calling runtime in a later turn, and the
  // buffer is pending until it does: an unmap() or destroy() before that
  // rejects it with an AbortError, even when Dawn has mapped the buffer
  // already (which it does within the call for an idle buffer).
  async::AsyncTaskHandle mapAsync(jsi::Runtime &runtime, uint64_t modeIn,
                                  std::optional<uint64_t> offset,
                                  std::optional<uint64_t> size);
  std::shared_ptr<ArrayBuffer> getMappedRange(std::optional<size_t> offset,
                                              std::optional<size_t> size);
  void unmap();
  void destroy();

  uint64_t getSize();
  double getUsage();
  wgpu::BufferMapState getMapState();

  std::string getLabel() { return _label; }
  void setLabel(const std::string &label) {
    _label = label;
    _instance.SetLabel(_label.c_str());
  }

  static void definePrototype(jsi::Runtime &runtime, jsi::Object &prototype) {
    installGetter(runtime, prototype, "__brand", &GPUBuffer::getBrand);
    installMethodWithRuntime(runtime, prototype, "mapAsync",
                             &GPUBuffer::mapAsync);
    installMethod(runtime, prototype, "getMappedRange",
                  &GPUBuffer::getMappedRange);
    installMethod(runtime, prototype, "unmap", &GPUBuffer::unmap);
    installMethod(runtime, prototype, "destroy", &GPUBuffer::destroy);
    installGetter(runtime, prototype, "size", &GPUBuffer::getSize);
    installGetter(runtime, prototype, "usage", &GPUBuffer::getUsage);
    installGetter(runtime, prototype, "mapState", &GPUBuffer::getMapState);
    installGetterSetter(runtime, prototype, "label", &GPUBuffer::getLabel,
                        &GPUBuffer::setLabel);
  }

  inline const wgpu::Buffer get() { return _instance; }

  size_t getMemoryPressure() override {
    // A buffer that can be mapped for reading comes with the block its ranges
    // are read from (see Mapping).
    const bool readable =
        static_cast<bool>(_instance.GetUsage() & wgpu::BufferUsage::MapRead);
    return static_cast<size_t>(getSize()) * (readable ? 2 : 1);
  }

private:
  // A mapAsync() whose promise has not settled. Shared with its callback,
  // which Dawn calls on any thread.
  struct PendingMap {
    enum class State { Pending, Settled, Aborted };
    std::atomic<State> state{State::Pending};

    // Whether this call is the one that ends the pending state.
    bool finish(State result) {
      auto expected = State::Pending;
      return state.compare_exchange_strong(expected, result);
    }
  };
  // Both with _mappingsMutex held.
  bool isMapPending() const {
    return _pendingMap != nullptr &&
           _pendingMap->state.load() == PendingMap::State::Pending;
  }
  void abortPendingMap() {
    if (_pendingMap != nullptr) {
      _pendingMap->finish(PendingMap::State::Aborted);
      _pendingMap.reset();
    }
  }

  wgpu::Buffer _instance;
  std::shared_ptr<async::RuntimeContext> _async;
  // Has the buffer's device asked while a mapAsync() is in flight.
  std::shared_ptr<async::DeviceTicker> _ticker;
  std::string _label;

  // A range handed to script by getMappedRange(), until the next unmap() or
  // destroy().
  //
  // Script never sees Dawn's memory. A JS ArrayBuffer cannot be detached from
  // here (the web detaches it in unmap()), so a view outlives the mapping, and
  // Dawn's pointer does not: it may point into a staging buffer that unmap()
  // frees, or into a buffer that destroy() frees. Each range is therefore
  // memory of our own, which the ArrayBuffer keeps alive, and the bytes are
  // copied: from Dawn when the range is handed out, to Dawn in unmap() when
  // the mapping can be written. Chrome does the same across its process
  // boundary: the page works on shared memory that the GPU process copies
  // from and to the mapped buffer
  // (gpu/command_buffer/service/dawn_service_memory_transfer_service.cc).
  //
  // Where that memory comes from depends on what unmap() does with it:
  // - A writable mapping gets a new block each time. What script writes
  //   through a view of an earlier mapping must never reach the buffer.
  // - A read mapping is served from one block, kept for as long as the buffer
  //   (_readBlock), as Chrome keeps one for a mappable buffer
  //   (dawn/wire/client/Buffer.cpp). Nothing is written back from it, so all
  //   that a view of an earlier mapping can do is show what was mapped last.
  //   A new block per mapping would cost its allocation and, above all, a
  //   collection each time: it has to be charged to the garbage collector.
  struct Mapping {
    uint64_t start;
    uint64_t end;
    std::shared_ptr<ArrayBuffer> block;
    inline bool intersects(uint64_t s, uint64_t e) const {
      return s < end && e > start;
    }
  };
  // A buffer can be reached from several runtimes, hence from several threads.
  // Guards the five members below.
  std::mutex _mappingsMutex;
  std::shared_ptr<PendingMap> _pendingMap;
  std::vector<Mapping> _mappings;
  // As large as the buffer, made by the first read mapping. Only the ranges
  // handed out are ever written to, so the rest of it costs no memory.
  std::shared_ptr<ArrayBuffer> _readBlock;
  // From createBuffer({ mappedAtCreation: true }) to the first unmap(): the
  // buffer holds zeroes, so a range does not need to be read from it.
  bool _mappedAtCreation;
  // Whether unmap() writes the ranges to the buffer: the mapping was made at
  // creation, or with GPUMapMode.WRITE.
  bool _writable;
};

} // namespace rnwgpu
