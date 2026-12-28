#pragma once

#include <cstdint>
#include <memory>
#include <optional>
#include <stdexcept>

#include "ArrayBuffer.h"

namespace rnwgpu {

// GPUBindingCommandsMixin.setImmediates(), the same on the three encoders.
// dataOffset and dataSize are in elements of a typed array, in bytes for an
// ArrayBuffer or a DataView. rangeOffset is in bytes, and is validated by Dawn
// with the size against maxImmediateSize.
template <typename Encoder>
void setImmediates(const Encoder &encoder, uint32_t rangeOffset,
                   const std::shared_ptr<ArrayBuffer> &data,
                   std::optional<uint64_t> dataOffset,
                   std::optional<uint64_t> dataSize) {
  const uint64_t elementSize = data->_bytesPerElement;
  const uint64_t elementCount = data->_size / elementSize;
  const uint64_t offset = dataOffset.value_or(0);
  if (offset > elementCount) {
    throw std::runtime_error(
        "setImmediates(): dataOffset is larger than data's size.");
  }
  const uint64_t count = dataSize.value_or(elementCount - offset);
  if (count > elementCount - offset) {
    throw std::runtime_error(
        "setImmediates(): dataOffset + dataSize is larger than data's size.");
  }
  const uint64_t size = count * elementSize;
  if (size % 4 != 0) {
    throw std::runtime_error(
        "setImmediates(): the size is not a multiple of 4 bytes.");
  }
  encoder.SetImmediates(rangeOffset,
                        static_cast<const uint8_t *>(data->_data) +
                            offset * elementSize,
                        static_cast<size_t>(size));
}

} // namespace rnwgpu
