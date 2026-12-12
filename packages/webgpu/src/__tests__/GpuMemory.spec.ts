import { client } from "./setup";

// Native only: a browser does not tell what a device holds.
describe("getGpuMemory", () => {
  it("counts the textures and the buffers alive on the device", async () => {
    if (client.OS !== "ios" && client.OS !== "android") {
      return;
    }
    const result = await client.eval(({ gpu }) =>
      gpu
        .requestAdapter()
        .then((adapter) => adapter!.requestDevice())
        .then((device) => {
          const before = RNWebGPU.getGpuMemory(device);
          const texture = device.createTexture({
            size: [256, 256],
            format: "rgba8unorm",
            usage: GPUTextureUsage.RENDER_ATTACHMENT,
          });
          const multisampled = device.createTexture({
            size: [64, 64],
            format: "rgba8unorm",
            sampleCount: 4,
            usage: GPUTextureUsage.RENDER_ATTACHMENT,
          });
          const depth = device.createTexture({
            size: [64, 64],
            format: "depth32float",
            usage: GPUTextureUsage.RENDER_ATTACHMENT,
          });
          const buffer = device.createBuffer({
            size: 4096,
            usage: GPUBufferUsage.COPY_DST,
          });
          const during = RNWebGPU.getGpuMemory(device);
          texture.destroy();
          multisampled.destroy();
          depth.destroy();
          buffer.destroy();
          const after = RNWebGPU.getGpuMemory(device);
          device.destroy();
          const destroyed = RNWebGPU.getGpuMemory(device);
          return { before, during, after, destroyed };
        }),
    );
    const { before, during, after, destroyed } = result;
    // Dawn's estimate: the texels of every sample, at the size of the format.
    const plain = 256 * 256 * 4;
    const msaa = 64 * 64 * 4 * 4;
    const depth = 64 * 64 * 4;
    expect(during.textures - before.textures).toBe(plain + msaa + depth);
    expect(during.msaaTextures - before.msaaTextures).toBe(msaa);
    expect(during.depthStencilTextures - before.depthStencilTextures).toBe(
      depth,
    );
    expect(during.buffers - before.buffers).toBeGreaterThanOrEqual(4096);
    // What is destroyed is not counted.
    expect(after.textures).toBe(before.textures);
    expect(after.buffers).toBe(before.buffers);
    // Dawn's own allocator, on Vulkan only.
    expect(during.allocated).toBeGreaterThanOrEqual(during.used);
    if (client.OS === "android") {
      expect(during.used).toBeGreaterThan(0);
    } else {
      expect(during.allocated).toBe(0);
      expect(during.used).toBe(0);
    }
    expect(destroyed.textures).toBe(0);
    expect(destroyed.buffers).toBe(0);
  });

  it("reads the same live buffer on a worklet and the main runtime", async () => {
    if (client.OS !== "ios" && client.OS !== "android") {
      return;
    }
    const result = await client.eval(({ gpu, workletSerialization }) =>
      gpu
        .requestAdapter()
        .then((adapter) => adapter!.requestDevice())
        .then((device) => {
          const buffer = device.createBuffer({
            size: 65536,
            usage: GPUBufferUsage.COPY_DST,
          });
          const main = RNWebGPU.getGpuMemory(device).buffers;
          return workletSerialization!.gpuMemory(device).then((memory) => {
            buffer.destroy();
            device.destroy();
            return { main, worklet: memory?.buffers };
          });
        }),
    );
    expect(result.main).toBeGreaterThanOrEqual(65536);
    expect(result.worklet).toBe(result.main);
  });

  it("can still report live resources after device loss", async () => {
    if (client.OS !== "ios" && client.OS !== "android") {
      return;
    }
    const result = await client.eval(({ gpu }) =>
      gpu
        .requestAdapter()
        .then((adapter) => adapter!.requestDevice())
        .then((device) => {
          const buffer = device.createBuffer({
            size: 65536,
            usage: GPUBufferUsage.COPY_DST,
          });
          (
            device as GPUDevice & { forceLossForTesting(): void }
          ).forceLossForTesting();
          return device.lost.then(() => {
            const lost = RNWebGPU.getGpuMemory(device);
            device.destroy();
            const destroyed = RNWebGPU.getGpuMemory(device);
            return { size: buffer.size, lost, destroyed };
          });
        }),
    );
    expect(result.lost.buffers).toBeGreaterThanOrEqual(result.size);
    expect(result.destroyed.buffers).toBe(0);
  });

  it("throws for anything but a device", async () => {
    if (client.OS !== "ios" && client.OS !== "android") {
      return;
    }
    const result = await client.eval(() => {
      try {
        RNWebGPU.getGpuMemory({} as GPUDevice);
        return "returned";
      } catch (error) {
        return "threw";
      }
    });
    expect(result).toBe("threw");
  });
});
