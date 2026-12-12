import type { GpuMemory } from "./types";

// Only the main runtime has RNWebGPU. Worklets can capture this host function
// by reference and call it on their own runtime with the device they use.
const readMemory =
  typeof RNWebGPU === "undefined" ? undefined : RNWebGPU.getGpuMemory;

/**
 * Returns Dawn's estimates for live textures and buffers in bytes, plus
 * allocator totals on Vulkan. Dawn currently counts only one depth slice
 * per mip level of a 3D texture.
 *
 * Dawn walks every texture and buffer of the device to answer, so this is
 * for an occasional reading, not for every frame. Call it from a runtime
 * that uses the device, like any method of the device. It works on a device
 * wrapped with `importDevice()` too. Device loss can leave resources alive.
 * After destroy(), texture and buffer totals are zero, though the allocator
 * may still hold memory.
 *
 * Not part of the WebGPU spec. Returns null on the Web, where the browser
 * does not tell.
 */
export const getGpuMemory = (device: GPUDevice): GpuMemory | null => {
  "worklet";
  return readMemory?.(device) ?? null;
};
