import { checkImage, client, encodeImage } from "./setup";

describe("GPUCanvasConfiguration", () => {
  // Draws on the mounted Canvas, so the frame comes from the native surface
  // configured with the mode, and reads it back before presenting it. A mode
  // the surface does not support falls back to FIFO, so every mode must give
  // the same image on every platform.
  it.each([undefined, "fifo", "fifo-relaxed", "immediate", "mailbox"] as const)(
    "renders to the native surface with presentMode %s",
    async (presentMode) => {
      if (client.OS !== "ios" && client.OS !== "android") {
        return;
      }
      const result = await client.eval(
        ({ device, gpu, views, mode, shaders }) => {
          const { triangleVertWGSL, redFragWGSL } = shaders;
          const size = 64;
          const ref = views!.canvas!;
          const ctx = ref.getContext("webgpu")!;
          const format = gpu.getPreferredCanvasFormat();
          const presentedBefore = ref.getStats().frames!.presented;
          device.pushErrorScope("validation");
          ctx.configure({
            device,
            format,
            alphaMode: "premultiplied",
            usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
            // JSON drops undefined, null stands in for it.
            presentMode: mode ?? undefined,
          });
          const canvas = ctx.canvas as HTMLCanvasElement;
          const { width, height } = canvas;
          canvas.width = size;
          canvas.height = size;
          try {
            const pipeline = device.createRenderPipeline({
              layout: "auto",
              vertex: {
                module: device.createShaderModule({ code: triangleVertWGSL }),
                entryPoint: "main",
              },
              fragment: {
                module: device.createShaderModule({ code: redFragWGSL }),
                entryPoint: "main",
                targets: [{ format }],
              },
            });
            const texture = ctx.getCurrentTexture();
            const bytesPerRow = size * 4;
            const buffer = device.createBuffer({
              size: bytesPerRow * size,
              usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
            });
            const encoder = device.createCommandEncoder();
            const pass = encoder.beginRenderPass({
              colorAttachments: [
                {
                  view: texture.createView(),
                  clearValue: [0, 0, 1, 1],
                  loadOp: "clear",
                  storeOp: "store",
                },
              ],
            });
            pass.setPipeline(pipeline);
            pass.draw(3);
            pass.end();
            encoder.copyTextureToBuffer({ texture }, { buffer, bytesPerRow }, [
              size,
              size,
            ]);
            device.queue.submit([encoder.finish()]);
            ctx.present();
            const validation = device.popErrorScope();
            const { surface, frames } = ref.getStats();
            const { attached } = surface!;
            const presented = frames!.presented - presentedBefore;
            return buffer
              .mapAsync(GPUMapMode.READ)
              .then(() => validation)
              .then((error) => {
                const data = Array.from(
                  new Uint8Array(buffer.getMappedRange()),
                );
                buffer.unmap();
                return {
                  image: { data, width: size, height: size, format },
                  attached,
                  presented,
                  error: error?.message ?? null,
                };
              });
          } finally {
            ctx.unconfigure();
            canvas.width = width;
            canvas.height = height;
          }
        },
        { mode: presentMode ?? null },
      );
      expect(result.error).toBeNull();
      expect(result.attached).toBe(true);
      expect(result.presented).toBe(1);
      checkImage(encodeImage(result.image), "snapshots/present-mode.png");
    },
  );

  it("warns when the surface does not support the present mode", async () => {
    // Metal has no relaxed FIFO. On Android it depends on the device.
    if (client.OS !== "ios") {
      return;
    }
    const warnings = await client.eval(({ device, gpu, views }) => {
      const ctx = views!.canvas!.getContext("webgpu")!;
      const messages: string[] = [];
      const { warn } = console;
      console.warn = (message: string) => messages.push(message);
      try {
        const format = gpu.getPreferredCanvasFormat();
        ctx.configure({ device, format, presentMode: "mailbox" });
        ctx.configure({ device, format, presentMode: "fifo-relaxed" });
        ctx.configure({ device, format, presentMode: "fifo-relaxed" });
      } finally {
        console.warn = warn;
        ctx.unconfigure();
      }
      return messages;
    });
    expect(warnings).toEqual([expect.stringContaining('"fifo-relaxed"')]);
  });

  it("rejects an unknown present mode", async () => {
    if (client.OS !== "ios" && client.OS !== "android") {
      return;
    }
    const result = await client.eval(({ device, gpu }) => {
      const ctx = RNWebGPU.MakeWebGPUCanvasContext(-4, 16, 16);
      try {
        ctx.configure({
          device,
          format: gpu.getPreferredCanvasFormat(),
          presentMode: "vsync" as GPUCanvasConfiguration["presentMode"],
        });
        return "configured";
      } catch (e) {
        return e instanceof Error ? e.message : String(e);
      } finally {
        ctx.unconfigure();
        RNWebGPU.destroyContext(-4);
      }
    });
    expect(result).toMatch(/'vsync' is not a valid enum value/);
  });
});
