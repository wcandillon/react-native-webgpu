import { client } from "./setup";

describe("Native canvas context", () => {
  it("returns the same texture within a frame, even after destroy", async () => {
    if (client.OS !== "ios" && client.OS !== "android") {
      return;
    }
    const result = await client.eval(({ device, gpu }) => {
      // The harness uses a JS offscreen polyfill; exercise the native context.
      const ctx = RNWebGPU.MakeWebGPUCanvasContext(-1, 16, 16);
      ctx.configure({ device, format: gpu.getPreferredCanvasFormat() });
      try {
        const texture = ctx.getCurrentTexture();
        const sameTexture = texture === ctx.getCurrentTexture();
        texture.destroy();
        return sameTexture && texture === ctx.getCurrentTexture();
      } finally {
        ctx.unconfigure();
        RNWebGPU.destroyContext(-1);
      }
    });
    expect(result).toBe(true);
  });

  // React's StrictMode runs the Canvas cleanup once right after mount and
  // keeps the context the first effect run made. A native view attaching its
  // surface after that cleanup must find the SurfaceInfo that context holds,
  // not a new one, so the registry keeps a retired SurfaceInfo for as long as
  // a context holds it. The attach is a find-or-create by id like a second
  // MakeWebGPUCanvasContext, which stands in for it here: the frame epoch is
  // per SurfaceInfo, so presenting through one context ends the other's frame
  // only when they share it.
  it("keeps the surface of a destroyed context for its id while the context lives", async () => {
    if (client.OS !== "ios" && client.OS !== "android") {
      return;
    }
    const result = await client.eval(({ device, gpu }) => {
      const config = { device, format: gpu.getPreferredCanvasFormat() };
      const kept = RNWebGPU.MakeWebGPUCanvasContext(-2, 16, 16);
      kept.configure(config);
      RNWebGPU.destroyContext(-2);
      const next = RNWebGPU.MakeWebGPUCanvasContext(-2, 16, 16);
      next.configure(config);
      try {
        const texture = next.getCurrentTexture();
        kept.present();
        return next.getCurrentTexture() !== texture;
      } finally {
        next.unconfigure();
        kept.unconfigure();
        RNWebGPU.destroyContext(-2);
      }
    });
    expect(result).toBe(true);
  });

  it.each(["srgb", "display-p3"] as const)(
    "configures a native canvas with colorSpace %s",
    async (colorSpace) => {
      if (client.OS !== "ios" && client.OS !== "android") {
        return;
      }
      const result = await client.eval(
        ({ device, gpu, colorSpace: space }) => {
          const ctx = RNWebGPU.MakeWebGPUCanvasContext(-3, 16, 16);
          try {
            // Every canvas format the library offers, so the layer tagging
            // runs for the 8-bit and the float path alike.
            for (const format of [
              gpu.getPreferredCanvasFormat(),
              "rgba16float" as GPUTextureFormat,
            ]) {
              ctx.configure({ device, format, colorSpace: space });
              if (ctx.getCurrentTexture().format !== format) {
                return false;
              }
            }
            return true;
          } finally {
            ctx.unconfigure();
            RNWebGPU.destroyContext(-3);
          }
        },
        { colorSpace },
      );
      expect(result).toBe(true);
    },
  );

  it.each(["standard", "extended"] as const)(
    "configures a native canvas with toneMapping mode %s",
    async (mode) => {
      if (client.OS !== "ios" && client.OS !== "android") {
        return;
      }
      const result = await client.eval(
        ({ device, gpu, mode: toneMappingMode }) => {
          const ctx = RNWebGPU.MakeWebGPUCanvasContext(-3, 16, 16);
          try {
            // Both formats: the extended range only applies to the float
            // one, the 8-bit one must accept the mode and ignore it.
            for (const format of [
              gpu.getPreferredCanvasFormat(),
              "rgba16float" as GPUTextureFormat,
            ]) {
              ctx.configure({
                device,
                format,
                toneMapping: { mode: toneMappingMode },
              });
              if (ctx.getCurrentTexture().format !== format) {
                return false;
              }
            }
            // Back to the default so the layer leaves the extended range.
            ctx.configure({ device, format: "rgba16float" });
            return ctx.getCurrentTexture().format === "rgba16float";
          } finally {
            ctx.unconfigure();
            RNWebGPU.destroyContext(-3);
          }
        },
        { mode },
      );
      expect(result).toBe(true);
    },
  );

  it("rejects an unknown toneMapping mode", async () => {
    if (client.OS !== "ios" && client.OS !== "android") {
      return;
    }
    const result = await client.eval(({ device, gpu }) => {
      const ctx = RNWebGPU.MakeWebGPUCanvasContext(-3, 16, 16);
      try {
        ctx.configure({
          device,
          format: gpu.getPreferredCanvasFormat(),
          toneMapping: { mode: "hdr" as GPUCanvasToneMappingMode },
        });
        return "configured";
      } catch (e) {
        return e instanceof Error ? e.message : String(e);
      } finally {
        ctx.unconfigure();
        RNWebGPU.destroyContext(-3);
      }
    });
    expect(result).toMatch(/GPUCanvasToneMappingMode/);
  });

  it("rejects an unknown colorSpace", async () => {
    if (client.OS !== "ios" && client.OS !== "android") {
      return;
    }
    const result = await client.eval(({ device, gpu }) => {
      const ctx = RNWebGPU.MakeWebGPUCanvasContext(-3, 16, 16);
      try {
        ctx.configure({
          device,
          format: gpu.getPreferredCanvasFormat(),
          colorSpace: "rec2020" as PredefinedColorSpace,
        });
        return "configured";
      } catch (e) {
        return e instanceof Error ? e.message : String(e);
      } finally {
        ctx.unconfigure();
        RNWebGPU.destroyContext(-3);
      }
    });
    expect(result).toMatch(/PredefinedColorSpace/);
  });

  it.each(["present", "configure", "unconfigure", "resize"] as const)(
    "returns a new texture after %s",
    async (operation) => {
      if (client.OS !== "ios" && client.OS !== "android") {
        return;
      }
      const result = await client.eval(
        ({ device, gpu, operation: transition }) => {
          const ctx = RNWebGPU.MakeWebGPUCanvasContext(-1, 16, 16);
          const config = { device, format: gpu.getPreferredCanvasFormat() };
          ctx.configure(config);
          try {
            const previous = ctx.getCurrentTexture();
            switch (transition) {
              case "present":
                ctx.present();
                break;
              case "configure":
                ctx.configure(config);
                break;
              case "unconfigure":
                ctx.unconfigure();
                ctx.configure(config);
                break;
              case "resize":
                ctx.canvas.width = 32;
                break;
            }
            const current = ctx.getCurrentTexture();
            return {
              changed: current !== previous,
              stable: current === ctx.getCurrentTexture(),
              width: current.width,
            };
          } finally {
            ctx.unconfigure();
            RNWebGPU.destroyContext(-1);
          }
        },
        { operation },
      );
      expect(result).toEqual({
        changed: true,
        stable: true,
        width: operation === "resize" ? 32 : 16,
      });
    },
  );

  it("returns its configuration", async () => {
    if (client.OS !== "ios" && client.OS !== "android") {
      return;
    }
    const result = await client.eval(({ device, gpu }) => {
      const ctx = RNWebGPU.MakeWebGPUCanvasContext(-4, 16, 16);
      const read = () => {
        const configuration = ctx.getConfiguration();
        if (!configuration) {
          return null;
        }
        return Object.assign({}, configuration, {
          device: configuration.device === device,
        });
      };
      try {
        const before = read();
        ctx.configure({ device, format: gpu.getPreferredCanvasFormat() });
        const defaults = read();
        ctx.configure({
          device,
          format: "rgba16float",
          usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
          viewFormats: ["rgba16float"],
          colorSpace: "display-p3",
          toneMapping: { mode: "extended" },
          alphaMode: "premultiplied",
        });
        const custom = read();
        ctx.unconfigure();
        return {
          before,
          defaults,
          custom,
          after: read(),
          format: gpu.getPreferredCanvasFormat(),
        };
      } finally {
        ctx.unconfigure();
        RNWebGPU.destroyContext(-4);
      }
    });
    expect(result.before).toBeNull();
    expect(result.after).toBeNull();
    // Android ignores toneMapping, and says so by leaving it out.
    const toneMapping = (mode: GPUCanvasToneMappingMode) =>
      client.OS === "ios" ? { toneMapping: { mode } } : {};
    expect(result.defaults).toEqual({
      device: true,
      format: result.format,
      usage: 0x10,
      viewFormats: [],
      colorSpace: "srgb",
      alphaMode: "opaque",
      ...toneMapping("standard"),
    });
    expect(result.custom).toEqual({
      device: true,
      format: "rgba16float",
      usage: 0x11,
      viewFormats: ["rgba16float"],
      colorSpace: "display-p3",
      alphaMode: "premultiplied",
      ...toneMapping("extended"),
    });
  });
});
