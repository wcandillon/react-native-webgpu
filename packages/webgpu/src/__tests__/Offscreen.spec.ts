import { client } from "./setup";

// GPUOffscreenCanvas is a JS shim. configure() used to ignore format, usage
// and viewFormats, always allocating the preferred canvas format, while
// getConfiguration() echoed the requested values. These cases run on the
// native example app, where that shim is the offscreen path.
describe("GPUOffscreenCanvas", () => {
  it("creates the texture in the configured format", async () => {
    if (client.OS !== "ios" && client.OS !== "android") {
      return;
    }
    const result = await client.eval(({ device, gpu, GPUOffscreenCanvas }) => {
      if (!GPUOffscreenCanvas) {
        throw new Error("GPUOffscreenCanvas is missing from the test context");
      }
      const canvas = new GPUOffscreenCanvas(64, 64);
      const ctx = canvas.getContext("webgpu")!;
      const preferred = gpu.getPreferredCanvasFormat();
      const requested =
        preferred === "bgra8unorm" ? "rgba8unorm" : "bgra8unorm";
      try {
        ctx.configure({ device, format: requested });
        return {
          preferred,
          requested,
          configured: ctx.getConfiguration()!.format,
          texture: ctx.getCurrentTexture().format,
        };
      } finally {
        ctx.unconfigure();
      }
    });
    expect(result.configured).toBe(result.requested);
    expect(result.texture).toBe(result.requested);
  });

  it("reports the texture format from getImageData()", async () => {
    if (client.OS !== "ios" && client.OS !== "android") {
      return;
    }
    const result = await client.eval(({ device, gpu, GPUOffscreenCanvas }) => {
      if (!GPUOffscreenCanvas) {
        throw new Error("GPUOffscreenCanvas is missing from the test context");
      }
      const canvas = new GPUOffscreenCanvas(64, 64);
      const ctx = canvas.getContext("webgpu")!;
      const preferred = gpu.getPreferredCanvasFormat();
      const requested =
        preferred === "bgra8unorm" ? "rgba8unorm" : "bgra8unorm";
      ctx.configure({ device, format: requested });
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginRenderPass({
        colorAttachments: [
          {
            view: ctx.getCurrentTexture().createView(),
            clearValue: [1, 0, 0, 1],
            loadOp: "clear",
            storeOp: "store",
          },
        ],
      });
      pass.end();
      device.queue.submit([encoder.finish()]);
      return canvas.getImageData().then((image) => {
        ctx.unconfigure();
        return {
          requested,
          format: image.format,
          pixel: image.data.slice(0, 4),
        };
      });
    });
    expect(result.format).toBe(result.requested);
    // A red clear is stored in the configured channel order: RGBA or BGRA.
    expect(result.pixel).toEqual(
      result.requested === "rgba8unorm" ? [255, 0, 0, 255] : [0, 0, 255, 255],
    );
  });

  it("reads back 8 bytes per pixel from rgba16float", async () => {
    if (client.OS !== "ios" && client.OS !== "android") {
      return;
    }
    const result = await client.eval(({ device, GPUOffscreenCanvas }) => {
      if (!GPUOffscreenCanvas) {
        throw new Error("GPUOffscreenCanvas is missing from the test context");
      }
      const canvas = new GPUOffscreenCanvas(64, 64);
      const ctx = canvas.getContext("webgpu")!;
      ctx.configure({ device, format: "rgba16float" });
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginRenderPass({
        colorAttachments: [
          {
            view: ctx.getCurrentTexture().createView(),
            clearValue: [1, 0, 0, 1],
            loadOp: "clear",
            storeOp: "store",
          },
        ],
      });
      pass.end();
      device.queue.submit([encoder.finish()]);
      return canvas.getImageData().then((image) => {
        ctx.unconfigure();
        return {
          format: image.format,
          byteLength: image.data.length,
          firstPixel: image.data.slice(0, 8),
          lastPixel: image.data.slice(-8),
        };
      });
    });
    // 1.0 is 0x3c00 as a 16-bit float, stored in little-endian order.
    const red = [0x00, 0x3c, 0, 0, 0, 0, 0x00, 0x3c];
    expect(result.format).toBe("rgba16float");
    expect(result.byteLength).toBe(64 * 64 * 8);
    expect(result.firstPixel).toEqual(red);
    expect(result.lastPixel).toEqual(red);
  });

  it("throws from getImageData() for a format it cannot read back", async () => {
    if (client.OS !== "ios" && client.OS !== "android") {
      return;
    }
    const message = await client.eval(({ device, GPUOffscreenCanvas }) => {
      if (!GPUOffscreenCanvas) {
        throw new Error("GPUOffscreenCanvas is missing from the test context");
      }
      const canvas = new GPUOffscreenCanvas(64, 64);
      const ctx = canvas.getContext("webgpu")!;
      ctx.configure({ device, format: "r8unorm" });
      try {
        canvas.getImageData();
        return "";
      } catch (e) {
        return (e as Error).message;
      } finally {
        ctx.unconfigure();
      }
    });
    expect(message).toContain("r8unorm");
  });

  it("applies usage and viewFormats from configure()", async () => {
    if (client.OS !== "ios" && client.OS !== "android") {
      return;
    }
    const result = await client.eval(({ device, GPUOffscreenCanvas }) => {
      if (!GPUOffscreenCanvas) {
        throw new Error("GPUOffscreenCanvas is missing from the test context");
      }
      const canvas = new GPUOffscreenCanvas(64, 64);
      const ctx = canvas.getContext("webgpu")!;
      try {
        ctx.configure({
          device,
          format: "rgba8unorm",
          usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_DST,
          viewFormats: ["rgba8unorm-srgb"],
        });
        const texture = ctx.getCurrentTexture();
        const configuration = ctx.getConfiguration()!;
        // A view in a listed viewFormat is valid only when configure() passed
        // that list through to the texture. createView() does not throw: an
        // invalid view is reported to the error scope.
        device.pushErrorScope("validation");
        texture.createView({ format: "rgba8unorm-srgb" });
        const viewError = device.popErrorScope();
        const configured = {
          configuredUsage: configuration.usage,
          configuredViewFormats: configuration.viewFormats,
          textureHasCopyDst:
            (texture.usage & GPUTextureUsage.COPY_DST) ===
            GPUTextureUsage.COPY_DST,
        };
        return viewError.then((error) => ({
          ...configured,
          viewError: error ? error.message : null,
        }));
      } finally {
        ctx.unconfigure();
      }
    });
    // RENDER_ATTACHMENT | COPY_DST, matching GPUTextureUsage on the device.
    expect(result.configuredUsage).toBe(0x10 | 0x02);
    expect(result.configuredViewFormats).toEqual(["rgba8unorm-srgb"]);
    expect(result.textureHasCopyDst).toBe(true);
    expect(result.viewError).toBeNull();
  });
});
