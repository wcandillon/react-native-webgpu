#pragma once
#include <jsi/jsi.h>

#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <memory>
#include <utility>

#include "JSIConverter.h"

namespace rnwgpu {

namespace jsi = facebook::jsi;

struct ArrayBuffer : jsi::MutableBuffer {
  // A view of memory that someone else owns and keeps alive.
  ArrayBuffer(void *data, size_t size, size_t bytesPerElement)
      : _data(data), _size(size), _bytesPerElement(bytesPerElement) {}

  // A block of `size` bytes that the buffer owns, and that lives for as long
  // as the JS ArrayBuffer made from it can be reached. Zeroed on request,
  // otherwise left for the caller to fill. Null when the memory cannot be had.
  static std::shared_ptr<ArrayBuffer> allocate(size_t size, bool zeroed) {
    // Never a null pointer, even for an empty block.
    const size_t bytes = size > 0 ? size : 1;
    void *storage = zeroed ? std::calloc(bytes, 1) : std::malloc(bytes);
    if (storage == nullptr) {
      return nullptr;
    }
    auto buffer = std::make_shared<ArrayBuffer>(storage, size, 1);
    buffer->_storage = storage;
    return buffer;
  }

  // A part of `block`, which it keeps alive.
  static std::shared_ptr<ArrayBuffer> slice(std::shared_ptr<ArrayBuffer> block,
                                            size_t offset, size_t size) {
    auto part = std::make_shared<ArrayBuffer>(block->data() + offset, size, 1);
    part->_block = std::move(block);
    return part;
  }

  ArrayBuffer(const ArrayBuffer &) = delete;
  ArrayBuffer &operator=(const ArrayBuffer &) = delete;

  ~ArrayBuffer() override { std::free(_storage); }

  size_t size() const override { return _size; }

  uint8_t *data() override { return static_cast<uint8_t *>(_data); }

  // How much of the memory it describes the buffer owns: all of a block made
  // with allocate(), none of a view or of a part of a block.
  size_t ownedSize() const { return _storage != nullptr ? _size : 0; }

  void *_data;
  size_t _size;
  size_t _bytesPerElement;

private:
  void *_storage = nullptr;
  std::shared_ptr<ArrayBuffer> _block;
};

static std::shared_ptr<ArrayBuffer>
createArrayBufferFromJSI(jsi::Runtime &runtime,
                         const jsi::ArrayBuffer &arrayBuffer,
                         size_t bytesPerElement) {
  auto size = arrayBuffer.size(runtime);
  return std::make_shared<ArrayBuffer>(arrayBuffer.data(runtime), size,
                                       bytesPerElement);
}

template <> struct JSIConverter<std::shared_ptr<ArrayBuffer>> {
  static std::shared_ptr<ArrayBuffer>
  fromJSI(jsi::Runtime &runtime, const jsi::Value &arg, bool outOfBound) {
    if (arg.isObject()) {
      auto obj = arg.getObject(runtime);
      if (obj.isArrayBuffer(runtime)) {
        return createArrayBufferFromJSI(runtime, obj.getArrayBuffer(runtime),
                                        1);
      }
      if (obj.hasProperty(runtime, "buffer")) {
        auto bufferProp = obj.getProperty(runtime, "buffer");
        if (bufferProp.isObject() &&
            bufferProp.getObject(runtime).isArrayBuffer(runtime)) {
          auto buff = bufferProp.getObject(runtime);
          auto arrayBuffer = buff.getArrayBuffer(runtime);
          const size_t bufferSize = arrayBuffer.size(runtime);

          // byteOffset / byteLength are user-readable JS properties, not values
          // the engine guarantees (unlike Dawn's node binding, which reads them
          // off the engine's typed-array view). Read them as doubles so we can
          // reject negative, non-integral, NaN/Inf, or oversized values before
          // they wrap around when cast to size_t.
          const double byteOffsetValue =
              obj.getProperty(runtime, "byteOffset").asNumber();
          const double byteLengthValue =
              obj.getProperty(runtime, "byteLength").asNumber();

          auto isValidByteIndex = [](double value) {
            return std::isfinite(value) && value >= 0.0 &&
                   value <= static_cast<double>(SIZE_MAX) &&
                   std::floor(value) == value;
          };
          if (!isValidByteIndex(byteOffsetValue) ||
              !isValidByteIndex(byteLengthValue)) {
            throw std::runtime_error(
                "ArrayBuffer::fromJSI: invalid byteOffset/byteLength");
          }

          const size_t byteOffset = static_cast<size_t>(byteOffsetValue);
          const size_t byteLength = static_cast<size_t>(byteLengthValue);

          // Overflow-safe bounds check: byteOffset + byteLength <= bufferSize.
          if (byteOffset > bufferSize ||
              byteLength > bufferSize - byteOffset) {
            throw std::runtime_error(
                "ArrayBuffer::fromJSI: view bounds [byteOffset, byteOffset + "
                "byteLength) exceed the backing ArrayBuffer size");
          }

          // BYTES_PER_ELEMENT is absent on a DataView; default to 1. A spoofed
          // object could report 0 (or a negative/NaN value), so clamp to a
          // minimum of 1 to avoid a later division by zero in writeBuffer.
          size_t bytesPerElements = 1;
          if (obj.hasProperty(runtime, "BYTES_PER_ELEMENT")) {
            auto bpe = obj.getProperty(runtime, "BYTES_PER_ELEMENT");
            if (bpe.isNumber()) {
              const double value = bpe.asNumber();
              if (std::isfinite(value) && value >= 1.0) {
                bytesPerElements = static_cast<size_t>(value);
              }
            }
          }

          return std::make_shared<ArrayBuffer>(
              arrayBuffer.data(runtime) + byteOffset, byteLength,
              bytesPerElements);
        }
      }
    }
    throw std::runtime_error("ArrayBuffer::fromJSI: argument is not an object "
                             "with an ArrayBuffer 'buffer' property");
  }

  static jsi::Value toJSI(jsi::Runtime &runtime,
                          std::shared_ptr<ArrayBuffer> arg) {
    const size_t owned = arg->ownedSize();
    jsi::ArrayBuffer result(runtime, std::move(arg));
    if (owned > 0) {
      // The engine does not count memory it did not allocate: without this a
      // loop over large mapped ranges would pile up blocks before any
      // collection ran.
      result.setExternalMemoryPressure(runtime, owned);
    }
    return result;
  }
};

} // namespace rnwgpu
