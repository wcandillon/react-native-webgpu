#pragma once

#include <string>
#include <utility>

#include <jsi/jsi.h>

#include "webgpu/webgpu_cpp.h"

namespace rnwgpu {

namespace jsi = facebook::jsi;

// What createRenderPipelineAsync() and createComputePipelineAsync() reject
// with. Its `reason` tells a descriptor that is not valid ("validation") from
// a valid one the driver could not build a pipeline for ("internal"): a
// mistake of the app from a device that falls short.
//
// The spec makes it a DOMException, which React Native has none of, so it is
// an Error here: it has a stack, `instanceof Error` holds, its `name` is
// "GPUPipelineError" and `instanceof GPUPipelineError` holds on a runtime the
// constructor is installed on.
class GPUPipelineError {
public:
  static constexpr const char *CLASS_NAME = "GPUPipelineError";

  // Installs the GPUPipelineError global: new GPUPipelineError(message,
  // { reason }), as in the spec. Once per runtime, like the other
  // constructors (see NativeObject::installConstructor).
  static void installConstructor(jsi::Runtime &runtime) {
    if (runtime.global().hasProperty(runtime, CLASS_NAME)) {
      return;
    }
    // A host function has no `this` of its own to fill: it returns the error
    // it makes, which `new` then evaluates to.
    auto ctor = jsi::Function::createFromHostFunction(
        runtime, jsi::PropNameID::forUtf8(runtime, CLASS_NAME), 2,
        [](jsi::Runtime &rt, const jsi::Value & /*thisVal*/,
           const jsi::Value *args, size_t count) -> jsi::Value {
          std::string reason;
          if (count > 1 && args[1].isObject()) {
            auto value = args[1].getObject(rt).getProperty(rt, "reason");
            if (value.isString()) {
              reason = value.getString(rt).utf8(rt);
            }
          }
          if (reason != "validation" && reason != "internal") {
            auto typeError = rt.global().getPropertyAsFunction(rt, "TypeError");
            throw jsi::JSError(
                rt, typeError.callAsConstructor(
                        rt, jsi::String::createFromUtf8(
                                rt, "GPUPipelineError: options.reason must be "
                                    "\"validation\" or \"internal\"")));
          }
          std::string message;
          if (count > 0 && !args[0].isUndefined()) {
            message = args[0].toString(rt).utf8(rt);
          }
          return make(rt, reason, message);
        });

    auto objectCtor = runtime.global().getPropertyAsObject(runtime, "Object");
    auto errorPrototype = runtime.global()
                              .getPropertyAsObject(runtime, "Error")
                              .getProperty(runtime, "prototype");
    jsi::Object prototype(runtime);
    objectCtor.getPropertyAsFunction(runtime, "setPrototypeOf")
        .call(runtime, prototype, errorPrototype);
    prototype.setProperty(runtime, "name",
                          jsi::String::createFromUtf8(runtime, CLASS_NAME));
    prototype.setProperty(runtime, "constructor", ctor);
    ctor.setProperty(runtime, "prototype", prototype);
    runtime.global().setProperty(runtime, CLASS_NAME, std::move(ctor));
  }

  // The error of a pipeline Dawn could not create asynchronously. Anything
  // but a validation error is an internal one: the spec has no other reason.
  static jsi::Value create(jsi::Runtime &runtime,
                           wgpu::CreatePipelineAsyncStatus status,
                           const std::string &message) {
    return make(runtime,
                status == wgpu::CreatePipelineAsyncStatus::ValidationError
                    ? "validation"
                    : "internal",
                message);
  }

private:
  static jsi::Value make(jsi::Runtime &runtime, const std::string &reason,
                         const std::string &message) {
    auto error = runtime.global()
                     .getPropertyAsFunction(runtime, "Error")
                     .callAsConstructor(
                         runtime, jsi::String::createFromUtf8(runtime, message))
                     .getObject(runtime);
    error.setProperty(runtime, "reason",
                      jsi::String::createFromUtf8(runtime, reason));
    auto ctor = runtime.global().getProperty(runtime, CLASS_NAME);
    auto prototype =
        ctor.isObject()
            ? ctor.getObject(runtime).getProperty(runtime, "prototype")
            : jsi::Value::undefined();
    if (prototype.isObject()) {
      runtime.global()
          .getPropertyAsObject(runtime, "Object")
          .getPropertyAsFunction(runtime, "setPrototypeOf")
          .call(runtime, error, prototype);
    } else {
      // A runtime the constructor is not installed on: the error says what
      // it is all the same.
      error.setProperty(runtime, "name",
                        jsi::String::createFromUtf8(runtime, CLASS_NAME));
    }
    return jsi::Value(runtime, error);
  }
};

} // namespace rnwgpu
