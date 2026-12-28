#pragma once

#include <memory>
#include <string>

#include "Unions.h"

#include "NativeObject.h"

#include "webgpu/webgpu_cpp.h"

namespace rnwgpu {

namespace jsi = facebook::jsi;

class GPUSupportedLimits : public NativeObject<GPUSupportedLimits> {
public:
  static constexpr const char *CLASS_NAME = "GPUSupportedLimits";

  GPUSupportedLimits(wgpu::Limits instance,
                     wgpu::CompatibilityModeLimits compat)
      : NativeObject(CLASS_NAME), _instance(instance), _compat(compat) {
    _instance.nextInChain = nullptr;
    _compat.nextInChain = nullptr;
  }

  // The limits of an adapter or a device. Dawn reports the per-stage storage
  // limits, which only differ from the PerShaderStage ones on a compatibility
  // device, in a chained struct. Null when it cannot tell.
  template <typename Source>
  static std::shared_ptr<GPUSupportedLimits> from(const Source &source) {
    wgpu::Limits limits{};
    wgpu::CompatibilityModeLimits compat{};
    limits.nextInChain = &compat;
    if (source.GetLimits(&limits) != wgpu::Status::Success) {
      return nullptr;
    }
    return std::make_shared<GPUSupportedLimits>(limits, compat);
  }

public:
  std::string getBrand() { return CLASS_NAME; }

  double getMaxTextureDimension1D();
  double getMaxTextureDimension2D();
  double getMaxTextureDimension3D();
  double getMaxTextureArrayLayers();
  double getMaxBindGroups();
  double getMaxBindGroupsPlusVertexBuffers();
  double getMaxBindingsPerBindGroup();
  double getMaxDynamicUniformBuffersPerPipelineLayout();
  double getMaxDynamicStorageBuffersPerPipelineLayout();
  double getMaxSampledTexturesPerShaderStage();
  double getMaxSamplersPerShaderStage();
  double getMaxStorageBuffersPerShaderStage();
  double getMaxStorageTexturesPerShaderStage();
  double getMaxUniformBuffersPerShaderStage();
  double getMaxUniformBufferBindingSize();
  double getMaxStorageBufferBindingSize();
  double getMinUniformBufferOffsetAlignment();
  double getMinStorageBufferOffsetAlignment();
  double getMaxVertexBuffers();
  double getMaxBufferSize();
  double getMaxVertexAttributes();
  double getMaxVertexBufferArrayStride();
  double getMaxInterStageShaderVariables();
  double getMaxColorAttachments();
  double getMaxColorAttachmentBytesPerSample();
  double getMaxComputeWorkgroupStorageSize();
  double getMaxComputeInvocationsPerWorkgroup();
  double getMaxComputeWorkgroupSizeX();
  double getMaxComputeWorkgroupSizeY();
  double getMaxComputeWorkgroupSizeZ();
  double getMaxComputeWorkgroupsPerDimension();
  double getMaxImmediateSize();
  double getMaxStorageBuffersInVertexStage();
  double getMaxStorageBuffersInFragmentStage();
  double getMaxStorageTexturesInVertexStage();
  double getMaxStorageTexturesInFragmentStage();

  static void definePrototype(jsi::Runtime &runtime, jsi::Object &prototype) {
    installGetter(runtime, prototype, "__brand", &GPUSupportedLimits::getBrand);
    installGetter(runtime, prototype, "maxTextureDimension1D",
                  &GPUSupportedLimits::getMaxTextureDimension1D);
    installGetter(runtime, prototype, "maxTextureDimension2D",
                  &GPUSupportedLimits::getMaxTextureDimension2D);
    installGetter(runtime, prototype, "maxTextureDimension3D",
                  &GPUSupportedLimits::getMaxTextureDimension3D);
    installGetter(runtime, prototype, "maxTextureArrayLayers",
                  &GPUSupportedLimits::getMaxTextureArrayLayers);
    installGetter(runtime, prototype, "maxBindGroups",
                  &GPUSupportedLimits::getMaxBindGroups);
    installGetter(runtime, prototype, "maxBindGroupsPlusVertexBuffers",
                  &GPUSupportedLimits::getMaxBindGroupsPlusVertexBuffers);
    installGetter(runtime, prototype, "maxBindingsPerBindGroup",
                  &GPUSupportedLimits::getMaxBindingsPerBindGroup);
    installGetter(
        runtime, prototype, "maxDynamicUniformBuffersPerPipelineLayout",
        &GPUSupportedLimits::getMaxDynamicUniformBuffersPerPipelineLayout);
    installGetter(
        runtime, prototype, "maxDynamicStorageBuffersPerPipelineLayout",
        &GPUSupportedLimits::getMaxDynamicStorageBuffersPerPipelineLayout);
    installGetter(runtime, prototype, "maxSampledTexturesPerShaderStage",
                  &GPUSupportedLimits::getMaxSampledTexturesPerShaderStage);
    installGetter(runtime, prototype, "maxSamplersPerShaderStage",
                  &GPUSupportedLimits::getMaxSamplersPerShaderStage);
    installGetter(runtime, prototype, "maxStorageBuffersPerShaderStage",
                  &GPUSupportedLimits::getMaxStorageBuffersPerShaderStage);
    installGetter(runtime, prototype, "maxStorageTexturesPerShaderStage",
                  &GPUSupportedLimits::getMaxStorageTexturesPerShaderStage);
    installGetter(runtime, prototype, "maxUniformBuffersPerShaderStage",
                  &GPUSupportedLimits::getMaxUniformBuffersPerShaderStage);
    installGetter(runtime, prototype, "maxUniformBufferBindingSize",
                  &GPUSupportedLimits::getMaxUniformBufferBindingSize);
    installGetter(runtime, prototype, "maxStorageBufferBindingSize",
                  &GPUSupportedLimits::getMaxStorageBufferBindingSize);
    installGetter(runtime, prototype, "minUniformBufferOffsetAlignment",
                  &GPUSupportedLimits::getMinUniformBufferOffsetAlignment);
    installGetter(runtime, prototype, "minStorageBufferOffsetAlignment",
                  &GPUSupportedLimits::getMinStorageBufferOffsetAlignment);
    installGetter(runtime, prototype, "maxVertexBuffers",
                  &GPUSupportedLimits::getMaxVertexBuffers);
    installGetter(runtime, prototype, "maxBufferSize",
                  &GPUSupportedLimits::getMaxBufferSize);
    installGetter(runtime, prototype, "maxVertexAttributes",
                  &GPUSupportedLimits::getMaxVertexAttributes);
    installGetter(runtime, prototype, "maxVertexBufferArrayStride",
                  &GPUSupportedLimits::getMaxVertexBufferArrayStride);
    installGetter(runtime, prototype, "maxInterStageShaderVariables",
                  &GPUSupportedLimits::getMaxInterStageShaderVariables);
    installGetter(runtime, prototype, "maxColorAttachments",
                  &GPUSupportedLimits::getMaxColorAttachments);
    installGetter(runtime, prototype, "maxColorAttachmentBytesPerSample",
                  &GPUSupportedLimits::getMaxColorAttachmentBytesPerSample);
    installGetter(runtime, prototype, "maxComputeWorkgroupStorageSize",
                  &GPUSupportedLimits::getMaxComputeWorkgroupStorageSize);
    installGetter(runtime, prototype, "maxComputeInvocationsPerWorkgroup",
                  &GPUSupportedLimits::getMaxComputeInvocationsPerWorkgroup);
    installGetter(runtime, prototype, "maxComputeWorkgroupSizeX",
                  &GPUSupportedLimits::getMaxComputeWorkgroupSizeX);
    installGetter(runtime, prototype, "maxComputeWorkgroupSizeY",
                  &GPUSupportedLimits::getMaxComputeWorkgroupSizeY);
    installGetter(runtime, prototype, "maxComputeWorkgroupSizeZ",
                  &GPUSupportedLimits::getMaxComputeWorkgroupSizeZ);
    installGetter(runtime, prototype, "maxComputeWorkgroupsPerDimension",
                  &GPUSupportedLimits::getMaxComputeWorkgroupsPerDimension);
    installGetter(runtime, prototype, "maxImmediateSize",
                  &GPUSupportedLimits::getMaxImmediateSize);
    installGetter(runtime, prototype, "maxStorageBuffersInVertexStage",
                  &GPUSupportedLimits::getMaxStorageBuffersInVertexStage);
    installGetter(runtime, prototype, "maxStorageBuffersInFragmentStage",
                  &GPUSupportedLimits::getMaxStorageBuffersInFragmentStage);
    installGetter(runtime, prototype, "maxStorageTexturesInVertexStage",
                  &GPUSupportedLimits::getMaxStorageTexturesInVertexStage);
    installGetter(runtime, prototype, "maxStorageTexturesInFragmentStage",
                  &GPUSupportedLimits::getMaxStorageTexturesInFragmentStage);
  }

  inline const wgpu::Limits get() { return _instance; }

private:
  wgpu::Limits _instance;
  wgpu::CompatibilityModeLimits _compat;
};

} // namespace rnwgpu
