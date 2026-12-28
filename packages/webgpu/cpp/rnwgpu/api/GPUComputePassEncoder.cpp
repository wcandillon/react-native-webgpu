#include "GPUComputePassEncoder.h"

#include "Immediates.h"
#include <memory>
#include <string>

namespace rnwgpu {

void GPUComputePassEncoder::setPipeline(
    std::shared_ptr<GPUComputePipeline> pipeline) {
  _instance.SetPipeline(pipeline->get());
}

void GPUComputePassEncoder::end() { _instance.End(); }

void GPUComputePassEncoder::setBindGroup(
    jsi::Runtime &runtime, uint32_t index,
    std::variant<std::nullptr_t, std::shared_ptr<GPUBindGroup>> bindGroup,
    std::optional<DynamicOffsets> dynamicOffsets,
    std::optional<uint64_t> dynamicOffsetsDataStart,
    std::optional<uint64_t> dynamicOffsetsDataLength) {
  rnwgpu::setBindGroup(runtime, _instance, index, bindGroup, dynamicOffsets,
                       dynamicOffsetsDataStart, dynamicOffsetsDataLength);
}

void GPUComputePassEncoder::dispatchWorkgroups(
    uint32_t workgroupCountX, std::optional<uint32_t> workgroupCountY,
    std::optional<uint32_t> workgroupCountZ) {
  _instance.DispatchWorkgroups(workgroupCountX, workgroupCountY.value_or(1),
                               workgroupCountZ.value_or(1));
}

void GPUComputePassEncoder::dispatchWorkgroupsIndirect(
    std::shared_ptr<GPUBuffer> indirectBuffer, uint64_t indirectOffset) {
  _instance.DispatchWorkgroupsIndirect(indirectBuffer->get(), indirectOffset);
}

void GPUComputePassEncoder::pushDebugGroup(std::string groupLabel) {
  _instance.PushDebugGroup(groupLabel.c_str());
}

void GPUComputePassEncoder::popDebugGroup() { _instance.PopDebugGroup(); }

void GPUComputePassEncoder::insertDebugMarker(std::string markerLabel) {
  _instance.InsertDebugMarker(markerLabel.c_str());
}

void GPUComputePassEncoder::setImmediates(uint32_t rangeOffset,
                                          std::shared_ptr<ArrayBuffer> data,
                                          std::optional<uint64_t> dataOffset,
                                          std::optional<uint64_t> dataSize) {
  rnwgpu::setImmediates(_instance, rangeOffset, data, dataOffset, dataSize);
}

} // namespace rnwgpu