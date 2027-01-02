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

  it.each([
    "rgba8unorm",
    "rgba8unorm-srgb",
    "bgra8unorm",
    "bgra8unorm-srgb",
    "rgb10a2unorm",
    "rgba16float",
  ] as const)("reads back RGBA pixels from %s", async (format) => {
    if (client.OS !== "ios" && client.OS !== "android") {
      return;
    }
    const result = await client.eval(
      ({ device, GPUOffscreenCanvas, format: canvasFormat }) => {
        if (!GPUOffscreenCanvas) {
          throw new Error(
            "GPUOffscreenCanvas is missing from the test context",
          );
        }
        // A width whose rows are not a multiple of 256 bytes.
        const canvas = new GPUOffscreenCanvas(3, 2);
        const ctx = canvas.getContext("webgpu")!;
        ctx.configure({ device, format: canvasFormat });
        const module = device.createShaderModule({
          code: `
            @vertex
            fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
              let uv = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
              return vec4f(uv * 2.0 - 1.0, 0.0, 1.0);
            }
            @fragment
            fn fs(@builtin(position) p: vec4f) -> @location(0) vec4f {
              var colors = array<vec3f, 6>(
                vec3f(1, 0, 0), vec3f(0, 1, 0), vec3f(0, 0, 1),
                vec3f(1, 1, 0), vec3f(0, 1, 1), vec3f(0, 0, 0),
              );
              let pixel = vec2u(p.xy);
              return vec4f(colors[pixel.y * 3 + pixel.x], 1);
            }`,
        });
        const pipeline = device.createRenderPipeline({
          layout: "auto",
          vertex: { module, entryPoint: "vs" },
          fragment: {
            module,
            entryPoint: "fs",
            targets: [{ format: canvasFormat }],
          },
        });
        const encoder = device.createCommandEncoder();
        const pass = encoder.beginRenderPass({
          colorAttachments: [
            {
              view: ctx.getCurrentTexture().createView(),
              loadOp: "clear",
              storeOp: "store",
            },
          ],
        });
        pass.setPipeline(pipeline);
        pass.draw(3);
        pass.end();
        device.queue.submit([encoder.finish()]);
        return canvas.getImageData().then((image) => {
          ctx.unconfigure();
          // Not the whole image: the app displays what looks like one.
          return { size: [image.width, image.height], data: image.data };
        });
      },
      { format },
    );
    expect(result.size).toEqual([3, 2]);
    expect(result.data).toEqual(
      [
        [255, 0, 0, 255],
        [0, 255, 0, 255],
        [0, 0, 255, 255],
        [255, 255, 0, 255],
        [0, 255, 255, 255],
        [0, 0, 0, 255],
      ].flat(),
    );
  });

  it("keeps the encoded values of the canvas", async () => {
    if (client.OS !== "ios" && client.OS !== "android") {
      return;
    }
    const result = await client.eval(({ device, GPUOffscreenCanvas }) => {
      if (!GPUOffscreenCanvas) {
        throw new Error("GPUOffscreenCanvas is missing from the test context");
      }
      const read = (format: GPUTextureFormat) => {
        const canvas = new GPUOffscreenCanvas(1, 1);
        const ctx = canvas.getContext("webgpu")!;
        ctx.configure({ device, format, usage: GPUTextureUsage.COPY_DST });
        device.queue.writeTexture(
          { texture: ctx.getCurrentTexture() },
          new Uint8Array([10, 100, 200, 128]),
          { bytesPerRow: 4 },
          [1, 1],
        );
        return canvas.getImageData().then((image) => {
          ctx.unconfigure();
          return image.data;
        });
      };
      return Promise.all([
        read("rgba8unorm"),
        read("rgba8unorm-srgb"),
        read("bgra8unorm"),
      ]);
    });
    expect(result).toEqual([
      [10, 100, 200, 128],
      [10, 100, 200, 128],
      [200, 100, 10, 128],
    ]);
  });

  it("rejects getImageData() for a format it cannot convert", async () => {
    if (client.OS !== "ios" && client.OS !== "android") {
      return;
    }
    const message = await client.eval(({ device, GPUOffscreenCanvas }) => {
      if (!GPUOffscreenCanvas) {
        throw new Error("GPUOffscreenCanvas is missing from the test context");
      }
      const canvas = new GPUOffscreenCanvas(1, 1);
      const ctx = canvas.getContext("webgpu")!;
      ctx.configure({ device, format: "rgba8uint" });
      return canvas.getImageData().then(
        () => "",
        (e: Error) => e.message,
      );
    });
    expect(message).toContain("getImageData() failed");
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
