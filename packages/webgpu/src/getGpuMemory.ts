import type { GpuMemory } from "./types";

/**
 * What a device holds in GPU memory, in bytes: its textures and its buffers,
 * and on Android what Dawn's allocator took from the driver for them (see
 * `GpuMemory`). It tells how much of the app's memory is WebGPU's, and what
 * was allocated when something went wrong: log it from a memory warning, an
 * out-of-memory error or a lost device.
 *
 * Dawn walks every texture and buffer of the device to answer, so this is
 * for an occasional reading, not for every frame. Call it from a runtime
 * that uses the device, like any method of the device. It works on a device
 * wrapped with `importDevice()` too, and on a lost or destroyed one, which
 * holds nothing.
 *
 * Not part of the WebGPU spec. Returns null on the Web, where the browser
 * does not tell.
 */
export const getGpuMemory = (device: GPUDevice): GpuMemory | null => {
  if (
    typeof RNWebGPU === "undefined" ||
    typeof RNWebGPU.getGpuMemory !== "function"
  ) {
    return null;
  }
  return RNWebGPU.getGpuMemory(device);
};
