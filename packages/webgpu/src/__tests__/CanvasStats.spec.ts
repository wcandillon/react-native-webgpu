import { client } from "./setup";

describe("Canvas statistics", () => {
  it("counts an acquired buffer once and keeps offscreen frames separate", async () => {
    if (client.OS !== "ios" && client.OS !== "android") {
      return;
    }
    const result = await client.eval(({ device, gpu }) => {
      const id = RNWebGPU.allocateContextId();
      const read = () => RNWebGPU.getCanvasStats(id);
      const empty = read();
      const ctx = RNWebGPU.MakeWebGPUCanvasContext(id, 16, 8);
      const format = gpu.getPreferredCanvasFormat();
      try {
        ctx.configure({ device, format });
        const configured = read();
        ctx.getCurrentTexture();
        ctx.getCurrentTexture();
        ctx.present();
        ctx.present();
        const first = read();
        // StrictMode can run the unmount cleanup before a surface attaches.
        // The live context still owns its counters while the id is retired.
        RNWebGPU.destroyContext(id);
        const retired = read();
        const next = RNWebGPU.MakeWebGPUCanvasContext(id, 16, 8);
        next.configure({ device, format: "rgba16float" });
        next.canvas.width = 32;
        next.getCurrentTexture();
        const second = read();
        ctx.unconfigure();
        return {
          empty,
          configured,
          first,
          retired,
          second,
          last: read(),
          format,
        };
      } finally {
        RNWebGPU.destroyContext(id);
      }
    });
    const { empty, configured, first, second, last, format } = result;
    expect(empty.surface).toBeNull();
    expect(empty.frames).toEqual({
      timeToFirstFrame: null,
      presented: 0,
      acquired: 0,
      offscreenAcquisitions: 0,
      acquireFailures: 0,
      presentFailures: 0,
      totalAcquisitionTime: 0,
      totalPresentationTime: 0,
    });
    expect(configured.frames).toEqual(empty.frames);
    expect(first.surface).toEqual({
      pixelWidth: 16,
      pixelHeight: 8,
      format,
      bytesPerBuffer: 512,
      attached: false,
    });
    expect(first.frames).toEqual({
      ...empty.frames,
      acquired: 1,
      offscreenAcquisitions: 1,
      totalAcquisitionTime: expect.any(Number),
    });
    expect(result.retired.frames).toEqual(first.frames);
    expect(result.retired.surface).toEqual(first.surface);
    expect(second.surface).toEqual({
      pixelWidth: 32,
      pixelHeight: 8,
      format: "rgba16float",
      bytesPerBuffer: 2048,
      attached: false,
    });
    expect(second.frames?.acquired).toBe(2);
    expect(second.frames?.offscreenAcquisitions).toBe(2);
    expect(second.frames?.totalAcquisitionTime).toBeGreaterThanOrEqual(
      first.frames!.totalAcquisitionTime,
    );
    expect(last.frames).toEqual(second.frames);
    expect(last.surface).toBeNull();
    expect(last.timestamp).toBeGreaterThanOrEqual(empty.timestamp);
  });

  it("reports native presentations on the mounted Canvas ref", async () => {
    if (client.OS !== "ios" && client.OS !== "android") {
      return;
    }
    const result = await client.eval(({ device, gpu, views }) => {
      const ref = views!.canvas!;
      const before = ref.getStats();
      const ctx = ref.getContext("webgpu")!;
      const format = gpu.getPreferredCanvasFormat();
      ctx.configure({ device, format });
      try {
        const draw = () => {
          const encoder = device.createCommandEncoder();
          encoder
            .beginRenderPass({
              colorAttachments: [
                {
                  view: ctx.getCurrentTexture().createView(),
                  loadOp: "clear",
                  storeOp: "store",
                  clearValue: [0, 0, 0, 0],
                },
              ],
            })
            .end();
          device.queue.submit([encoder.finish()]);
          ctx.present();
          return ref.getStats();
        };
        const first = draw();
        ctx.present(); // No new texture.
        const again = ref.getStats();
        const second = draw();
        return { before, first, again, second, format };
      } finally {
        ctx.unconfigure();
      }
    });
    const { before, first, again, second, format } = result;
    expect(before.surface).toBeNull();
    expect(first.surface).toMatchObject({ attached: true, format });
    expect(first.frames?.presented).toBe(before.frames!.presented + 1);
    expect(first.frames?.timeToFirstFrame).toBeGreaterThanOrEqual(0);
    expect(again.frames).toEqual(first.frames);
    expect(second.frames?.timeToFirstFrame).toBe(
      first.frames?.timeToFirstFrame,
    );
    expect(second.frames?.presented).toBe(first.frames!.presented + 1);
    expect(second.frames?.acquired).toBe(before.frames!.acquired + 2);
    expect(second.frames?.totalPresentationTime).toBeGreaterThanOrEqual(
      first.frames!.totalPresentationTime,
    );
  });
});
