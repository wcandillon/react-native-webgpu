#pragma once

#include <memory>
#include <optional>

#include <jsi/jsi.h>

#include "GPUTexture.h"
#include "GPUTextureView.h"
#include "JSIConverter.h"

namespace rnwgpu {

namespace jsi = facebook::jsi;

// The spec's "get as texture view": where a descriptor takes a GPUTextureView
// it also takes a GPUTexture, which stands for its default view. The texture
// has to be told apart here, the converter of GPUTextureView casts whatever
// native object it is given.
inline std::shared_ptr<GPUTextureView>
textureViewFromJSI(jsi::Runtime &runtime, const jsi::Value &value) {
  if (value.isObject()) {
    auto object = value.getObject(runtime);
    if (object.hasNativeState<GPUTexture>(runtime)) {
      return object.getNativeState<GPUTexture>(runtime)->createView(
          std::nullopt);
    }
  }
  return JSIConverter<std::shared_ptr<GPUTextureView>>::fromJSI(runtime, value,
                                                                false);
}

} // namespace rnwgpu
