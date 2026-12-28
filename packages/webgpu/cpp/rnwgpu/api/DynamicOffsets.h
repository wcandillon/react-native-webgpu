#pragma once

#include <cstdint>
#include <cstring>
#include <memory>
#include <optional>
#include <utility>
#include <variant>
#include <vector>

#include "webgpu/webgpu_cpp.h"

#include "ArrayBuffer.h"
#include "GPUBindGroup.h"
#include "JSIConverter.h"

namespace rnwgpu {

namespace jsi = facebook::jsi;

// The dynamic offsets of setBindGroup(): an array of numbers or a Uint32Array.
struct DynamicOffsets {
  std::vector<uint32_t> values;
};

template <> struct JSIConverter<DynamicOffsets> {
  static DynamicOffsets fromJSI(jsi::Runtime &runtime, const jsi::Value &arg,
                                bool outOfBound) {
    if (arg.isObject()) {
      auto object = arg.getObject(runtime);
      if (object.isArray(runtime)) {
        return {JSIConverter<std::vector<uint32_t>>::fromJSI(runtime, arg,
                                                             outOfBound)};
      }
      if (object.instanceOf(runtime, runtime.global().getPropertyAsFunction(
                                         runtime, "Uint32Array"))) {
        auto data = JSIConverter<std::shared_ptr<ArrayBuffer>>::fromJSI(
            runtime, arg, outOfBound);
        DynamicOffsets offsets;
        offsets.values.resize(data->_size / sizeof(uint32_t));
        if (!offsets.values.empty()) {
          std::memcpy(offsets.values.data(), data->_data,
                      offsets.values.size() * sizeof(uint32_t));
        }
        return offsets;
      }
    }
    // A TypeError in JS (see NativeObject::withWebIDLConversions).
    throw RangeTypeError(
        "setBindGroup(): the dynamic offsets are not an array or a "
        "Uint32Array.");
  }
  static jsi::Value toJSI(jsi::Runtime & /*runtime*/, DynamicOffsets /*arg*/) {
    throw std::runtime_error("Invalid DynamicOffsets::toJSI()");
  }
};

// GPUBindingCommandsMixin.setBindGroup(), the same on the three encoders.
// start and length select a part of the offsets, in elements.
template <typename Encoder>
void setBindGroup(jsi::Runtime &runtime, const Encoder &encoder, uint32_t index,
                  const std::variant<std::nullptr_t,
                                     std::shared_ptr<GPUBindGroup>> &bindGroup,
                  const std::optional<DynamicOffsets> &dynamicOffsets,
                  std::optional<uint64_t> start,
                  std::optional<uint32_t> length) {
  const uint32_t *offsets = nullptr;
  uint64_t count = 0;
  if (dynamicOffsets.has_value()) {
    const auto &values = dynamicOffsets->values;
    const uint64_t first = start.value_or(0);
    // The subtraction cannot wrap: first is checked before it.
    if (first > values.size() || length.value_or(0) > values.size() - first) {
      auto rangeError =
          runtime.global().getPropertyAsFunction(runtime, "RangeError");
      throw jsi::JSError(
          runtime,
          rangeError.callAsConstructor(
              runtime,
              jsi::String::createFromAscii(
                  runtime, "setBindGroup(): dynamicOffsetsDataStart + "
                           "dynamicOffsetsDataLength is larger than the "
                           "length of dynamicOffsetsData.")));
    }
    count = length.has_value() ? length.value() : values.size() - first;
    offsets = count > 0 ? values.data() + first : nullptr;
  }
  auto *group = std::get_if<std::shared_ptr<GPUBindGroup>>(&bindGroup);
  encoder.SetBindGroup(index, group ? (*group)->get() : nullptr,
                       static_cast<size_t>(count), offsets);
}

} // namespace rnwgpu
