#pragma once

#include <limits>
#include <map>
#include <memory>
#include <optional>
#include <string>
#include <type_traits>
#include <utility>
#include <variant>
#include <vector>

#include "webgpu/webgpu_cpp.h"

#include "EnforceRange.h"
#include "GPUBindGroupDescriptor.h"
#include "GPUBindGroupEntry.h"
#include "GPUBindGroupLayoutDescriptor.h"
#include "GPUBindGroupLayoutEntry.h"
#include "GPUBlendComponent.h"
#include "GPUBlendState.h"
#include "GPUBufferBinding.h"
#include "GPUBufferBindingLayout.h"
#include "GPUBufferDescriptor.h"
#include "GPUColor.h"
#include "GPUColorTargetState.h"
#include "GPUCommandBufferDescriptor.h"
#include "GPUCommandEncoderDescriptor.h"
#include "GPUComputePassDescriptor.h"
#include "GPUComputePassTimestampWrites.h"
#include "GPUComputePipelineDescriptor.h"
#include "GPUDepthStencilState.h"
#include "GPUDeviceDescriptor.h"
#include "GPUExternalTextureBindingLayout.h"
#include "GPUFragmentState.h"
#include "GPUImageCopyBuffer.h"
#include "GPUImageCopyTexture.h"
#include "GPUImageCopyTextureTagged.h"
#include "GPUImageDataLayout.h"
#include "GPUMultisampleState.h"
#include "GPUPipelineLayoutDescriptor.h"
#include "GPUPrimitiveState.h"
#include "GPUProgrammableStage.h"
#include "GPUQuerySetDescriptor.h"
#include "GPUQueueDescriptor.h"
#include "GPURenderBundleDescriptor.h"
#include "GPURenderBundleEncoderDescriptor.h"
#include "GPURenderPassColorAttachment.h"
#include "GPURenderPassDepthStencilAttachment.h"
#include "GPURenderPassDescriptor.h"
#include "GPURenderPassTimestampWrites.h"
#include "GPURenderPipelineDescriptor.h"
#include "GPURequestAdapterOptions.h"
#include "GPUSamplerBindingLayout.h"
#include "GPUSamplerDescriptor.h"
#include "GPUShaderModuleCompilationHint.h"
#include "GPUShaderModuleDescriptor.h"
#include "GPUStencilFaceState.h"
#include "GPUStorageTextureBindingLayout.h"
#include "GPUTextureBindingLayout.h"
#include "GPUTextureDescriptor.h"
#include "GPUTextureViewDescriptor.h"
#include "GPUVertexAttribute.h"
#include "GPUVertexBufferLayout.h"
#include "GPUVertexState.h"
#include "Unions.h"

namespace rnwgpu {

class Convertor {
public:
  ~Convertor() {
    for (auto &free : free_) {
      free();
    }
  }

  template <typename OUT, typename IN>
  [[nodiscard]] inline bool operator()(OUT &&out, IN &&in) {
    return Convert(std::forward<OUT>(out), std::forward<IN>(in));
  }

  template <typename OUT, typename IN>
  [[nodiscard]] inline bool operator()(OUT *&out_els, size_t &out_count,
                                       const std::vector<IN> &in) {
    return Convert(out_els, out_count, in);
  }

  template <typename OUT, typename IN>
  [[nodiscard]] inline bool Convert(OUT *&out_els, size_t &out_count,
                                    const std::optional<std::vector<IN>> &in) {
    if (!in.has_value()) {
      out_els = nullptr;
      out_count = 0;
      return true;
    }
    return Convert(out_els, out_count, in.value());
  }

  template <typename OUT, typename IN>
  [[nodiscard]] inline bool Convert(OUT *&out_els, size_t &out_count,
                                    const std::vector<IN> &in) {
    if (in.size() == 0) {
      out_els = nullptr;
      out_count = 0;
      return true;
    }
    auto *els = Allocate<std::remove_const_t<OUT>>(in.size());
    for (size_t i = 0; i < in.size(); i++) {
      if (!Convert(els[i], in[i])) {
        return false;
      }
    }
    out_els = els;
    return Convert(out_count, in.size());
  }

  template <typename OUT, typename IN>
  [[nodiscard]] inline bool
  Convert(OUT *&out_els, size_t &out_count,
          const std::vector<std::variant<std::nullptr_t, IN>> &in) {
    if (in.size() == 0) {
      out_els = nullptr;
      out_count = 0;
      return true;
    }
    // A null entry keeps its index, as the spec says: it stays the default
    // struct, which Dawn reads as an unused slot (a vertex buffer layout with
    // no attributes, an Undefined color target or format, an attachment with
    // no view).
    auto *els = Allocate<std::remove_const_t<OUT>>(in.size());
    for (size_t i = 0; i < in.size(); i++) {
      if (auto ptr = std::get_if<IN>(&in[i])) {
        if (!Convert(els[i], *ptr)) {
          return false;
        }
      }
    }
    out_els = els;
    return Convert(out_count, in.size());
  }

  template <typename OUT, typename INKEY, typename INVALUE>
  [[nodiscard]] inline bool
  Convert(OUT *&out_els, size_t &out_count,
          const std::optional<std::map<INKEY, INVALUE>> &in) {
    if (!in.has_value() || in.value().size() == 0) {
      out_els = nullptr;
      out_count = 0;
      return true;
    }
    auto val = in.value();
    auto *els = Allocate<std::remove_const_t<OUT>>(val.size());
    size_t i = 0;
    for (const auto &item : val) {
      if (!Convert(els[i], item.first, item.second)) {
        return false;
      }
      i++;
    }
    out_els = els;
    return Convert(out_count, val.size());
  }

  // A null handle becomes nullptr. A null struct or enum stays at its
  // default, which is how a null entry in a slot list (vertex buffers, color
  // targets, color attachments, color formats, bind group layouts) keeps its
  // index: Dawn reads the default value as an unused slot.
  template <typename T>
  [[nodiscard]] bool Convert(T &out, const std::nullptr_t &in) {
    if constexpr (std::is_assignable_v<T &, std::nullptr_t>) {
      out = nullptr;
    } else {
      out = T{};
    }
    return true;
  }

  [[nodiscard]] bool Convert(wgpu::Bool &out, const bool &in) {
    out = in;
    return true;
  }

  // JS numbers destined for an integer field are WebIDL [EnforceRange]
  // integers in WebGPU, so an out-of-range value is a TypeError rather than a
  // silent wrap (and an undefined cast). The enums that come as a number are
  // the flags, `[EnforceRange] unsigned long` too.
  template <typename T>
  [[nodiscard]] typename std::enable_if<
      (std::is_arithmetic<T>::value || std::is_enum<T>::value), bool>::type
  Convert(T &out, const double &in) {
    if constexpr (std::is_integral_v<T> && !std::is_same_v<T, bool>) {
      out = enforceRange<T>(in);
    } else if constexpr (std::is_enum_v<T>) {
      out = static_cast<T>(enforceRange<uint32_t>(in));
    } else {
      out = static_cast<T>(in);
    }
    return true;
  }

  template <typename T>
  [[nodiscard]] typename std::enable_if<std::is_enum<T>::value, bool>::type
  Convert(T &out, const T &in) {
    out = in;
    return true;
  }

  [[nodiscard]] bool Convert(wgpu::OptionalBool &out,
                             const std::optional<bool> &in) {
    out = in;
    return true;
  }

  [[nodiscard]] bool Convert(wgpu::StringView &out, const std::string &in) {
    out = {in.data(), in.size()};
    return true;
  }

  [[nodiscard]] bool Convert(const char *&out, const std::string &in) {
    out = in.c_str();
    return true;
  }

  template <typename OUT, typename IN>
  [[nodiscard]] bool Convert(OUT &out, const std::optional<IN> &in) {
    if (in.has_value()) {
      return Convert(out, in.value());
    }
    return true;
  }

  template <typename T, typename = void>
  struct has_get_member : std::false_type {};

  template <typename T>
  struct has_get_member<T, std::void_t<decltype(std::declval<T>().get())>>
      : std::true_type {};

  template <typename OUT, typename IN>
  [[nodiscard]] bool Convert(OUT &out, const std::shared_ptr<IN> &in) {
    if constexpr (has_get_member<IN>::value) {
      out = in->get();
      return true;
    } else {
      return Convert(out, *in);
    }
  }

  template <typename OUT, typename IN,
            typename _ = std::enable_if_t<!std::is_same_v<IN, std::string>>>
  [[nodiscard]] inline bool Convert(OUT *&out, const std::optional<IN> &in) {
    if (in.has_value()) {
      auto *el = Allocate<std::remove_const_t<OUT>>();
      if (!Convert(*el, in.value())) {
        return false;
      }
      out = el;
    } else {
      out = nullptr;
    }
    return true;
  }

  template <typename OUT, typename IN>
  [[nodiscard]] bool Convert(OUT &out,
                             const std::variant<std::nullptr_t, IN> &in) {
    if (std::holds_alternative<std::nullptr_t>(in)) {
      return Convert(out, std::get<std::nullptr_t>(in));
    }
    return Convert(out, std::get<IN>(in));
  }

  [[nodiscard]] bool Convert(wgpu::Origin3D &out, const GPUOrigin3D &in) {
    return Convert(out.x, in.x) && Convert(out.y, in.y) && Convert(out.z, in.z);
  }

  [[nodiscard]] bool Convert(wgpu::Extent3D &out, const GPUExtent3D &in) {
    return Convert(out.width, in.width) && Convert(out.height, in.height) &&
           Convert(out.depthOrArrayLayers, in.depthOrArrayLayers);
  }

  [[nodiscard]] bool Convert(wgpu::BindGroupLayoutEntry &out,
                             const GPUBindGroupLayoutEntry &in) {
    out = {};
    if (!Convert(out.binding, in.binding) ||
        !Convert(out.visibility, in.visibility) ||
        !Convert(out.buffer, in.buffer) || !Convert(out.sampler, in.sampler) ||
        !Convert(out.texture, in.texture) ||
        !Convert(out.storageTexture, in.storageTexture)) {
      return false;
    }
    if (in.externalTexture.has_value() &&
        in.externalTexture.value() != nullptr) {
      // External texture layouts bind via a chained struct rather than a
      // direct field on BindGroupLayoutEntry. The chained struct must outlive
      // the BindGroupLayoutEntry until Device::CreateBindGroupLayout returns,
      // so we allocate it on the Convertor's arena.
      auto *chain = Allocate<wgpu::ExternalTextureBindingLayout>();
      out.nextInChain = chain;
    }
    return true;
  }

  [[nodiscard]] bool Convert(wgpu::BlendComponent &out,
                             const GPUBlendComponent &in) {
    out = {};
    return Convert(out.operation, in.operation) &&
           Convert(out.dstFactor, in.dstFactor) &&
           Convert(out.srcFactor, in.srcFactor);
  }

  [[nodiscard]] bool Convert(wgpu::BlendState &out, const GPUBlendState &in) {
    out = {};
    return Convert(out.alpha, in.alpha) && Convert(out.color, in.color);
  }

  [[nodiscard]] bool Convert(wgpu::BufferBindingLayout &out,
                             const GPUBufferBindingLayout &in) {
    // here the buffer property is set so type is set to its default value
    if (!in.type.has_value()) {
      out.type = wgpu::BufferBindingType::Uniform;
    }
    return Convert(out.type, in.type) &&
           Convert(out.hasDynamicOffset, in.hasDynamicOffset) &&
           Convert(out.minBindingSize, in.minBindingSize);
  }

  [[nodiscard]] bool Convert(wgpu::BufferDescriptor &out,
                             const GPUBufferDescriptor &in) {
    return Convert(out.size, in.size) && Convert(out.usage, in.usage) &&
           Convert(out.mappedAtCreation, in.mappedAtCreation) &&
           Convert(out.label, in.label);
  }

  [[nodiscard]] bool Convert(wgpu::Color &out, const GPUColor &in) {
    return Convert(out.r, in.r) && Convert(out.g, in.g) &&
           Convert(out.b, in.b) && Convert(out.a, in.a);
  }

  [[nodiscard]] bool Convert(wgpu::ColorTargetState &out,
                             const GPUColorTargetState &in) {
    out = {};
    return Convert(out.blend, in.blend) && Convert(out.format, in.format) &&
           Convert(out.writeMask, in.writeMask);
  }

  [[nodiscard]] bool Convert(wgpu::ComputePassDescriptor &out,
                             const GPUComputePassDescriptor &in) {
    return Convert(out.timestampWrites, in.timestampWrites) &&
           Convert(out.label, in.label);
  }

  [[nodiscard]] bool Convert(wgpu::PassTimestampWrites &out,
                             const GPUComputePassTimestampWrites &in) {
    return Convert(out.querySet, in.querySet) &&
           Convert(out.beginningOfPassWriteIndex,
                   in.beginningOfPassWriteIndex) &&
           Convert(out.endOfPassWriteIndex, in.endOfPassWriteIndex);
  }

  [[nodiscard]] bool Convert(wgpu::ComputePipelineDescriptor &out,
                             const GPUComputePipelineDescriptor &in) {
    return Convert(out.compute, in.compute) && Convert(out.layout, in.layout) &&
           Convert(out.label, in.label);
  }

  [[nodiscard]] bool Convert(wgpu::DepthStencilState &out,
                             const GPUDepthStencilState &in) {
    return Convert(out.format, in.format) &&
           Convert(out.depthWriteEnabled, in.depthWriteEnabled) &&
           Convert(out.depthCompare, in.depthCompare) &&
           Convert(out.stencilFront, in.stencilFront) &&
           Convert(out.stencilBack, in.stencilBack) &&
           Convert(out.stencilReadMask, in.stencilReadMask) &&
           Convert(out.stencilWriteMask, in.stencilWriteMask) &&
           Convert(out.depthBias, in.depthBias) &&
           Convert(out.depthBiasSlopeScale, in.depthBiasSlopeScale) &&
           Convert(out.depthBiasClamp, in.depthBiasClamp);
  }

  [[nodiscard]] bool Convert(wgpu::DeviceDescriptor &out,
                             const GPUDeviceDescriptor &in) {
    if (in.requiredFeatures.has_value()) {
      if (!Convert(out.requiredFeatures, out.requiredFeatureCount,
                   in.requiredFeatures.value())) {
        return false;
      }
    }

    if (in.requiredLimits.has_value()) {
      const auto &limits = in.requiredLimits.value();
      auto *requiredLimits = Allocate<wgpu::Limits>();
      auto *compatLimits = Allocate<wgpu::CompatibilityModeLimits>();
      requiredLimits->nextInChain = compatLimits;
      for (const auto &[key, limit] : limits) {
        if (!limit.has_value()) {
          continue;
        }
        // GPUSize64, an [EnforceRange] integer. Most of Dawn's limits have 32
        // bits: no adapter supports a larger one.
        const uint64_t value = enforceRange<uint64_t>(*limit);
        const auto set = [&key = key, value](auto &out) {
          using Limit = std::decay_t<decltype(out)>;
          // The largest value of the type is how Dawn spells "not asked for".
          if (value >= std::numeric_limits<Limit>::max()) {
            throw NamedError("OperationError",
                             "requestDevice: requiredLimits." + key + " (" +
                                 std::to_string(value) +
                                 ") is more than any adapter supports.");
          }
          out = static_cast<Limit>(value);
        };
        if (key == "maxTextureDimension1D") {
          set(requiredLimits->maxTextureDimension1D);
        } else if (key == "maxTextureDimension2D") {
          set(requiredLimits->maxTextureDimension2D);
        } else if (key == "maxTextureDimension3D") {
          set(requiredLimits->maxTextureDimension3D);
        } else if (key == "maxTextureArrayLayers") {
          set(requiredLimits->maxTextureArrayLayers);
        } else if (key == "maxBindGroups") {
          set(requiredLimits->maxBindGroups);
        } else if (key == "maxBindGroupsPlusVertexBuffers") {
          set(requiredLimits->maxBindGroupsPlusVertexBuffers);
        } else if (key == "maxBindingsPerBindGroup") {
          set(requiredLimits->maxBindingsPerBindGroup);
        } else if (key == "maxDynamicUniformBuffersPerPipelineLayout") {
          set(requiredLimits->maxDynamicUniformBuffersPerPipelineLayout);
        } else if (key == "maxDynamicStorageBuffersPerPipelineLayout") {
          set(requiredLimits->maxDynamicStorageBuffersPerPipelineLayout);
        } else if (key == "maxSampledTexturesPerShaderStage") {
          set(requiredLimits->maxSampledTexturesPerShaderStage);
        } else if (key == "maxSamplersPerShaderStage") {
          set(requiredLimits->maxSamplersPerShaderStage);
        } else if (key == "maxStorageBuffersPerShaderStage") {
          set(requiredLimits->maxStorageBuffersPerShaderStage);
        } else if (key == "maxStorageTexturesPerShaderStage") {
          set(requiredLimits->maxStorageTexturesPerShaderStage);
        } else if (key == "maxUniformBuffersPerShaderStage") {
          set(requiredLimits->maxUniformBuffersPerShaderStage);
        } else if (key == "maxUniformBufferBindingSize") {
          set(requiredLimits->maxUniformBufferBindingSize);
        } else if (key == "maxStorageBufferBindingSize") {
          set(requiredLimits->maxStorageBufferBindingSize);
        } else if (key == "minUniformBufferOffsetAlignment") {
          set(requiredLimits->minUniformBufferOffsetAlignment);
        } else if (key == "minStorageBufferOffsetAlignment") {
          set(requiredLimits->minStorageBufferOffsetAlignment);
        } else if (key == "maxVertexBuffers") {
          set(requiredLimits->maxVertexBuffers);
        } else if (key == "maxBufferSize") {
          set(requiredLimits->maxBufferSize);
        } else if (key == "maxVertexAttributes") {
          set(requiredLimits->maxVertexAttributes);
        } else if (key == "maxVertexBufferArrayStride") {
          set(requiredLimits->maxVertexBufferArrayStride);
        } else if (key == "maxInterStageShaderVariables") {
          set(requiredLimits->maxInterStageShaderVariables);
        } else if (key == "maxColorAttachments") {
          set(requiredLimits->maxColorAttachments);
        } else if (key == "maxColorAttachmentBytesPerSample") {
          set(requiredLimits->maxColorAttachmentBytesPerSample);
        } else if (key == "maxComputeWorkgroupStorageSize") {
          set(requiredLimits->maxComputeWorkgroupStorageSize);
        } else if (key == "maxComputeInvocationsPerWorkgroup") {
          set(requiredLimits->maxComputeInvocationsPerWorkgroup);
        } else if (key == "maxComputeWorkgroupSizeX") {
          set(requiredLimits->maxComputeWorkgroupSizeX);
        } else if (key == "maxComputeWorkgroupSizeY") {
          set(requiredLimits->maxComputeWorkgroupSizeY);
        } else if (key == "maxComputeWorkgroupSizeZ") {
          set(requiredLimits->maxComputeWorkgroupSizeZ);
        } else if (key == "maxComputeWorkgroupsPerDimension") {
          set(requiredLimits->maxComputeWorkgroupsPerDimension);
        } else if (key == "maxImmediateSize") {
          set(requiredLimits->maxImmediateSize);
        } else if (key == "maxStorageBuffersInVertexStage") {
          set(compatLimits->maxStorageBuffersInVertexStage);
        } else if (key == "maxStorageBuffersInFragmentStage") {
          set(compatLimits->maxStorageBuffersInFragmentStage);
        } else if (key == "maxStorageTexturesInVertexStage") {
          set(compatLimits->maxStorageTexturesInVertexStage);
        } else if (key == "maxStorageTexturesInFragmentStage") {
          set(compatLimits->maxStorageTexturesInFragmentStage);
        } else {
          throw NamedError("OperationError",
                           "requestDevice: \"" + key +
                               "\" in requiredLimits is not a limit.");
        }
      }
      out.requiredLimits = requiredLimits;
    }
    return Convert(out.defaultQueue, in.defaultQueue) &&
           Convert(out.label, in.label);
  }

  [[nodiscard]] bool Convert(wgpu::ExternalTextureBindingLayout &out,
                             const GPUExternalTextureBindingLayout & /*in*/) {
    // ExternalTextureBindingLayout carries no fields of its own; its presence
    // (as a chained struct) is what marks the entry as an external texture.
    out = {};
    return true;
  }

  [[nodiscard]] bool Convert(wgpu::ConstantEntry &out, const std::string &key,
                             const double &value) {
    out.key = ConvertStringReplacingNull(key);
    out.value = value;
    return true;
  }

  [[nodiscard]] bool Convert(wgpu::FragmentState &out,
                             const GPUFragmentState &in) {
    out = {};

    // Replace nulls in the entryPoint name with another character that's
    // disallowed in WGSL identifiers. This is so that using "main\0" doesn't
    // match an entryPoint named "main".
    out.entryPoint = in.entryPoint
                         ? ConvertStringReplacingNull(in.entryPoint.value())
                         : nullptr;
    return Convert(out.targets, out.targetCount, in.targets) && //
           Convert(out.module, in.module) &&
           Convert(out.constants, out.constantCount, in.constants);
  }

  [[nodiscard]] bool Convert(wgpu::TexelCopyBufferInfo &out,
                             const GPUImageCopyBuffer &in) {
    out = {};
    out.buffer = in.buffer->get();
    return Convert(out.layout.offset, in.offset) &&
           Convert(out.layout.bytesPerRow, in.bytesPerRow) &&
           Convert(out.layout.rowsPerImage, in.rowsPerImage);
  }

  [[nodiscard]] bool Convert(wgpu::TexelCopyTextureInfo &out,
                             const GPUImageCopyTexture &in) {
    return Convert(out.origin, in.origin) && Convert(out.texture, in.texture) &&
           Convert(out.mipLevel, in.mipLevel) && Convert(out.aspect, in.aspect);
  }

  [[nodiscard]] bool Convert(wgpu::TexelCopyBufferLayout &out,
                             const GPUImageDataLayout &in) {
    out = {};
    return Convert(out.bytesPerRow, in.bytesPerRow) &&
           Convert(out.offset, in.offset) &&
           Convert(out.rowsPerImage, in.rowsPerImage);
  }

  [[nodiscard]] bool Convert(wgpu::MultisampleState &out,
                             const GPUMultisampleState &in) {
    return Convert(out.count, in.count) && Convert(out.mask, in.mask) &&
           Convert(out.alphaToCoverageEnabled, in.alphaToCoverageEnabled);
  }

  [[nodiscard]] bool Convert(wgpu::PipelineLayoutDescriptor &out,
                             const GPUPipelineLayoutDescriptor &in) {
    return Convert(out.bindGroupLayouts, out.bindGroupLayoutCount,
                   in.bindGroupLayouts) &&
           Convert(out.immediateSize, in.immediateSize) &&
           Convert(out.label, in.label);
  }

  [[nodiscard]] bool Convert(wgpu::PrimitiveState &out,
                             const GPUPrimitiveState &in) {
    out = {};

    if (in.unclippedDepth.has_value()) {
      out.unclippedDepth = in.unclippedDepth.value();
    }

    return Convert(out.topology, in.topology) &&
           Convert(out.stripIndexFormat, in.stripIndexFormat) &&
           Convert(out.frontFace, in.frontFace) &&
           Convert(out.cullMode, in.cullMode);
  }

  [[nodiscard]] bool Convert(wgpu::ComputeState &out,
                             const GPUProgrammableStage &in) {
    out = {};
    out.module = in.module->get();

    // Replace nulls in the entryPoint name with another character that's
    // disallowed in WGSL identifiers. This is so that using "main\0" doesn't
    // match an entryPoint named "main".
    out.entryPoint = in.entryPoint
                         ? ConvertStringReplacingNull(in.entryPoint.value())
                         : nullptr;
    return Convert(out.constants, out.constantCount, in.constants);
  }

  [[nodiscard]] bool Convert(wgpu::QuerySetDescriptor &out,
                             const GPUQuerySetDescriptor &in) {
    return Convert(out.type, in.type) && Convert(out.count, in.count) &&
           Convert(out.label, in.label);
  }

  [[nodiscard]] bool Convert(wgpu::RenderBundleEncoderDescriptor &out,
                             const GPURenderBundleEncoderDescriptor &in) {
    return Convert(out.depthReadOnly, in.depthReadOnly) &&
           Convert(out.stencilReadOnly, in.stencilReadOnly) &&
           Convert(out.colorFormats, out.colorFormatCount, in.colorFormats) &&
           Convert(out.depthStencilFormat, in.depthStencilFormat) &&
           Convert(out.sampleCount, in.sampleCount) &&
           Convert(out.label, in.label);
  }

  [[nodiscard]] bool Convert(wgpu::RenderPassColorAttachment &out,
                             const GPURenderPassColorAttachment &in) {
    return Convert(out.view, in.view) &&
           Convert(out.depthSlice, in.depthSlice) &&
           Convert(out.resolveTarget, in.resolveTarget) &&
           Convert(out.clearValue, in.clearValue) &&
           Convert(out.loadOp, in.loadOp) && Convert(out.storeOp, in.storeOp);
  }

  [[nodiscard]] bool Convert(wgpu::RenderPassDepthStencilAttachment &out,
                             const GPURenderPassDepthStencilAttachment &in) {
    return Convert(out.view, in.view) &&
           Convert(out.depthClearValue, in.depthClearValue) &&
           Convert(out.depthLoadOp, in.depthLoadOp) &&
           Convert(out.depthStoreOp, in.depthStoreOp) &&
           Convert(out.depthReadOnly, in.depthReadOnly) &&
           Convert(out.stencilClearValue, in.stencilClearValue) &&
           Convert(out.stencilLoadOp, in.stencilLoadOp) &&
           Convert(out.stencilStoreOp, in.stencilStoreOp) &&
           Convert(out.stencilReadOnly, in.stencilReadOnly);
  }

  [[nodiscard]] bool Convert(wgpu::PassTimestampWrites &out,
                             const GPURenderPassTimestampWrites &in) {
    return Convert(out.querySet, in.querySet) &&
           Convert(out.beginningOfPassWriteIndex,
                   in.beginningOfPassWriteIndex) &&
           Convert(out.endOfPassWriteIndex, in.endOfPassWriteIndex);
  }

  [[nodiscard]] bool Convert(wgpu::RenderPipelineDescriptor &out,
                             const GPURenderPipelineDescriptor &in) {
    return Convert(out.vertex, in.vertex) &&
           Convert(out.primitive, in.primitive) &&
           Convert(out.depthStencil, in.depthStencil) &&
           Convert(out.multisample, in.multisample) &&
           Convert(out.fragment, in.fragment) &&
           Convert(out.layout, in.layout) && Convert(out.label, in.label);
  }

  [[nodiscard]] bool Convert(wgpu::RequestAdapterOptions &out,
                             const GPURequestAdapterOptions &in) {
    return Convert(out.powerPreference, in.powerPreference) &&
           Convert(out.forceFallbackAdapter, in.forceFallbackAdapter);
  }

  [[nodiscard]] bool Convert(wgpu::SamplerBindingLayout &out,
                             const GPUSamplerBindingLayout &in) {
    // here the buffer property is set so type is set to its default value
    if (!in.type.has_value()) {
      out.type = wgpu::SamplerBindingType::Filtering;
    }
    return Convert(out.type, in.type);
  }

  [[nodiscard]] bool Convert(wgpu::SamplerDescriptor &out,
                             const GPUSamplerDescriptor &in) {
    if (in.maxAnisotropy.has_value()) {
      out.maxAnisotropy = clampToRange<uint16_t>(in.maxAnisotropy.value());
    }
    return Convert(out.addressModeU, in.addressModeU) &&
           Convert(out.addressModeV, in.addressModeV) &&
           Convert(out.addressModeW, in.addressModeW) &&
           Convert(out.magFilter, in.magFilter) &&
           Convert(out.minFilter, in.minFilter) &&
           Convert(out.mipmapFilter, in.mipmapFilter) &&
           Convert(out.lodMinClamp, in.lodMinClamp) &&
           Convert(out.lodMaxClamp, in.lodMaxClamp) &&
           Convert(out.compare, in.compare) && Convert(out.label, in.label);
  }

  [[nodiscard]] bool Convert(wgpu::StencilFaceState &out,
                             const GPUStencilFaceState &in) {
    return Convert(out.compare, in.compare) && Convert(out.failOp, in.failOp) &&
           Convert(out.depthFailOp, in.depthFailOp) &&
           Convert(out.passOp, in.passOp);
  }

  [[nodiscard]] bool Convert(wgpu::StorageTextureBindingLayout &out,
                             const GPUStorageTextureBindingLayout &in) {
    if (!in.access.has_value()) {
      out.access = wgpu::StorageTextureAccess::WriteOnly;
    }
    return Convert(out.access, in.access) && Convert(out.format, in.format) &&
           Convert(out.viewDimension, in.viewDimension);
  }

  [[nodiscard]] bool Convert(wgpu::TextureBindingLayout &out,
                             const GPUTextureBindingLayout &in) {
    if (!in.sampleType.has_value()) {
      out.sampleType = wgpu::TextureSampleType::Float;
    }
    return Convert(out.sampleType, in.sampleType) &&
           Convert(out.viewDimension, in.viewDimension) &&
           Convert(out.multisampled, in.multisampled);
  }

  [[nodiscard]] bool Convert(wgpu::TextureDescriptor &out,
                             const GPUTextureDescriptor &in) {
    if (in.viewFormats.has_value()) {
      if (!Convert(out.viewFormats, out.viewFormatCount,
                   in.viewFormats.value())) {
        return false;
      }
    }
    if (in.textureBindingViewDimension.has_value()) {
      auto *chain = Allocate<wgpu::TextureBindingViewDimension>();
      chain->textureBindingViewDimension =
          in.textureBindingViewDimension.value();
      out.nextInChain = chain;
    }
    return Convert(out.size, in.size) &&
           Convert(out.mipLevelCount, in.mipLevelCount) &&
           Convert(out.sampleCount, in.sampleCount) &&
           Convert(out.dimension, in.dimension) &&
           Convert(out.format, in.format) && Convert(out.usage, in.usage) &&
           Convert(out.label, in.label);
  }

  [[nodiscard]] bool Convert(wgpu::TextureViewDescriptor &out,
                             const GPUTextureViewDescriptor &in) {
    // Chained only when it does something: Dawn wants the
    // "texture-component-swizzle" feature as soon as the struct is there.
    if (in.swizzle.has_value()) {
      auto swizzle = ConvertSwizzle(in.swizzle.value());
      if (in.swizzle.value() != "rgba") {
        auto *chain = Allocate<wgpu::TextureComponentSwizzleDescriptor>();
        chain->swizzle = swizzle;
        out.nextInChain = chain;
      }
    }
    return Convert(out.format, in.format) &&
           Convert(out.dimension, in.dimension) &&
           Convert(out.aspect, in.aspect) &&
           Convert(out.baseMipLevel, in.baseMipLevel) &&
           Convert(out.mipLevelCount, in.mipLevelCount) &&
           Convert(out.baseArrayLayer, in.baseArrayLayer) &&
           Convert(out.arrayLayerCount, in.arrayLayerCount) &&
           Convert(out.usage, in.usage) && Convert(out.label, in.label);
  }

  [[nodiscard]] bool Convert(wgpu::VertexAttribute &out,
                             const GPUVertexAttribute &in) {
    return Convert(out.format, in.format) && Convert(out.offset, in.offset) &&
           Convert(out.shaderLocation, in.shaderLocation);
  }

  [[nodiscard]] bool Convert(wgpu::VertexBufferLayout &out,
                             const GPUVertexBufferLayout &in) {
    out = {};
    /*
     TODO:
     -    if (in.stepMode == wgpu::VertexStepMode::VertexBufferNotUsed) {
     -      return Convert(out.stepMode, in.stepMode);
     -    }
     */
    // stepMode defaults to "vertex" in the spec. Leaving it Undefined would
    // make Dawn read a layout with no attributes as an unused slot.
    out.stepMode = wgpu::VertexStepMode::Vertex;
    return Convert(out.attributes, out.attributeCount, in.attributes) &&
           Convert(out.arrayStride, in.arrayStride) &&
           Convert(out.stepMode, in.stepMode);
  }

  [[nodiscard]] bool Convert(wgpu::VertexState &out, const GPUVertexState &in) {
    out = {};
    // Replace nulls in the entryPoint name with another character that's
    // disallowed in WGSL identifiers. This is so that using "main\0" doesn't
    // match an entryPoint named "main".
    out.entryPoint = in.entryPoint
                         ? ConvertStringReplacingNull(in.entryPoint.value())
                         : nullptr;
    return Convert(out.module, in.module) &&
           Convert(out.buffers, out.bufferCount, in.buffers) &&
           Convert(out.constants, out.constantCount, in.constants);
  }

  [[nodiscard]] bool Convert(wgpu::CommandBufferDescriptor &out,
                             const GPUCommandBufferDescriptor &in) {
    return Convert(out.label, in.label);
  }

  [[nodiscard]] bool Convert(wgpu::CommandEncoderDescriptor &out,
                             const GPUCommandEncoderDescriptor &in) {
    return Convert(out.label, in.label);
  }

  [[nodiscard]] bool Convert(wgpu::QueueDescriptor &out,
                             const GPUQueueDescriptor &in) {
    return Convert(out.label, in.label);
  }

  [[nodiscard]] bool Convert(wgpu::RenderBundleDescriptor &out,
                             const GPURenderBundleDescriptor &in) {
    return Convert(out.label, in.label);
  }

  [[nodiscard]] bool Convert(wgpu::BindGroupEntry &out,
                             const GPUBindGroupEntry &in) {
    out = {};
    if (!Convert(out.binding, in.binding)) {
      return false;
    }

    if (in.sampler != nullptr) {
      return Convert(out.sampler, in.sampler);
    }
    if (in.textureView != nullptr) {
      return Convert(out.textureView, in.textureView);
    }
    if (in.buffer != nullptr) {
      auto buffer = in.buffer->buffer;
      out.size = wgpu::kWholeSize;
      if (!buffer || !Convert(out.offset, in.buffer->offset) ||
          !Convert(out.size, in.buffer->size)) {
        return false;
      }
      out.buffer = buffer->get();
      return true;
    }
    if (in.externalTexture != nullptr) {
      // External textures bind via a chained struct rather than a direct field
      // on BindGroupEntry. The chained struct must outlive the
      // BindGroupEntry until Device::CreateBindGroup returns, so we allocate
      // it on the Convertor's arena.
      auto *chain = Allocate<wgpu::ExternalTextureBindingEntry>();
      chain->externalTexture = in.externalTexture->get();
      out.nextInChain = chain;
      return true;
    }
    return false;
  }

private:
  static wgpu::TextureComponentSwizzle
  ConvertSwizzle(const std::string &swizzle) {
    const auto component = [&](size_t i) {
      switch (i < swizzle.size() ? swizzle[i] : '\0') {
      case 'r':
        return wgpu::ComponentSwizzle::R;
      case 'g':
        return wgpu::ComponentSwizzle::G;
      case 'b':
        return wgpu::ComponentSwizzle::B;
      case 'a':
        return wgpu::ComponentSwizzle::A;
      case '0':
        return wgpu::ComponentSwizzle::Zero;
      case '1':
        return wgpu::ComponentSwizzle::One;
      default:
        // A TypeError in JS, as the spec asks.
        throw RangeTypeError("The swizzle '" + swizzle +
                             "' does not match [rgba01]{4}.");
      }
    };
    if (swizzle.size() > 4) {
      component(swizzle.size());
    }
    wgpu::TextureComponentSwizzle result;
    result.r = component(0);
    result.g = component(1);
    result.b = component(2);
    result.a = component(3);
    return result;
  }

  char *ConvertStringReplacingNull(std::string_view in) {
    char *out = Allocate<char>(in.size() + 1);
    out[in.size()] = '\0';

    for (size_t i = 0; i < in.size(); i++) {
      if (in[i] == '\0') {
        out[i] = '#';
      } else {
        out[i] = in[i];
      }
    }

    return out;
  }

  template <typename T> T *Allocate(size_t n = 1) {
    auto *ptr = new T[n]{};
    free_.emplace_back([ptr] { delete[] ptr; });
    return ptr;
  }

  std::vector<std::function<void()>> free_;
};

} // namespace rnwgpu
