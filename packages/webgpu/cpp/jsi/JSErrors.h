#pragma once

#include <jsi/jsi.h>

#include "rnwgpu/NamedError.h"

namespace rnwgpu {

namespace jsi = facebook::jsi;

// The JS error of a NamedError. TypeError and RangeError are made with their
// own constructor. The others are DOMExceptions on the web, which React Native
// has none of: they are an Error with that `name` (as GPUPipelineError is), so
// that they have a stack and `instanceof Error` holds.
inline jsi::Value makeJSError(jsi::Runtime& runtime, const NamedError& error) {
  const bool isNative = error.name() == "TypeError" || error.name() == "RangeError";
  auto message = jsi::String::createFromUtf8(runtime, error.what());
  auto value = runtime.global()
                   .getPropertyAsFunction(runtime, isNative ? error.name().c_str() : "Error")
                   .callAsConstructor(runtime, message);
  if (!isNative && error.name() != "Error") {
    // Not enumerable, like the name of any error.
    jsi::Object descriptor(runtime);
    descriptor.setProperty(runtime, "value", jsi::String::createFromUtf8(runtime, error.name()));
    descriptor.setProperty(runtime, "configurable", true);
    descriptor.setProperty(runtime, "writable", true);
    runtime.global()
        .getPropertyAsObject(runtime, "Object")
        .getPropertyAsFunction(runtime, "defineProperty")
        .call(runtime, value, jsi::String::createFromAscii(runtime, "name"), descriptor);
  }
  return value;
}

} // namespace rnwgpu
