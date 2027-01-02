import { PNG } from "pngjs";

import { client } from "./setup";

// Chrome encodes a default (sRGB) ImageBitmap into Display-P3 as:
//   red  [255, 0, 0]   -> [234, 51, 35]
//   lime [0, 255, 0]   -> [117, 251, 76]
// Those values are the 8-bit result of decoding sRGB, converting primaries,
// and encoding again with the sRGB transfer curve.
const SRGB_RED = [255, 0, 0, 255];
const SRGB_LIME = [0, 255, 0, 255];
const P3_RED = [234, 51, 35, 255];
const P3_LIME = [117, 251, 76, 255];

type CopyResult = {
  omitted: number[];
  srgb: number[];
  p3: number[];
};

const expectPixel = (actual: number[], expected: number[]) => {
  expect(actual.length).toBe(expected.length);
  actual.forEach((value, i) => {
    expect(Math.abs(value - expected[i])).toBeLessThanOrEqual(1);
  });
};

const solidPngBase64 = (rgba: number[]) => {
  const png = new PNG({ width: 2, height: 2 });
  const [r, g, b, a] = rgba;
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = r;
    png.data[i + 1] = g;
    png.data[i + 2] = b;
    png.data[i + 3] = a;
  }
  return PNG.sync.write(png).toString("base64");
};

describe("copyExternalImageToTexture destination colorSpace", () => {
  it.each([
    {
      name: "red",
      png: solidPngBase64([255, 0, 0, 255]),
      srgb: SRGB_RED,
      p3: P3_RED,
    },
    {
      name: "lime",
      png: solidPngBase64([0, 255, 0, 255]),
      srgb: SRGB_LIME,
      p3: P3_LIME,
    },
  ])("encodes a $name ImageBitmap for srgb and display-p3", async (swatch) => {
    const result = await client.eval<{ png: string }, CopyResult>(
      ({ device, png }) => {
        const binary = atob(png);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) {
          bytes[i] = binary.charCodeAt(i);
        }
        // React Native's Blob constructor rejects ArrayBuffer views; Chrome
        // createImageBitmap() needs a Blob.
        let source: Blob | ArrayBuffer = bytes.buffer;
        try {
          source = new Blob([bytes], { type: "image/png" });
        } catch {
          source = bytes.buffer;
        }
        const readback = (
          bitmap: ImageBitmap,
          colorSpace?: PredefinedColorSpace,
        ) => {
          const texture = device.createTexture({
            size: [bitmap.width, bitmap.height],
            format: "rgba8unorm",
            usage:
              GPUTextureUsage.COPY_DST |
              GPUTextureUsage.COPY_SRC |
              GPUTextureUsage.RENDER_ATTACHMENT,
          });
          device.queue.copyExternalImageToTexture(
            { source: bitmap },
            colorSpace ? { texture, colorSpace } : { texture },
            [bitmap.width, bitmap.height],
          );
          const bytesPerRow = 256;
          const output = device.createBuffer({
            size: bytesPerRow * bitmap.height,
            usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
          });
          const encoder = device.createCommandEncoder();
          encoder.copyTextureToBuffer(
            { texture },
            { buffer: output, bytesPerRow },
            [bitmap.width, bitmap.height],
          );
          device.queue.submit([encoder.finish()]);
          return output.mapAsync(GPUMapMode.READ).then(() => {
            const pixel = Array.from(
              new Uint8Array(output.getMappedRange()).slice(0, 4),
            );
            output.unmap();
            output.destroy();
            texture.destroy();
            return pixel;
          });
        };
        return createImageBitmap(source as ImageBitmapSource, {
          premultiplyAlpha: "none",
        }).then((bitmap) =>
          readback(bitmap).then((omitted) =>
            readback(bitmap, "srgb").then((srgb) =>
              readback(bitmap, "display-p3").then((p3) => {
                bitmap.close();
                return { omitted, srgb, p3 };
              }),
            ),
          ),
        );
      },
      { png: swatch.png },
    );

    expectPixel(result.omitted, swatch.srgb);
    expectPixel(result.srgb, swatch.srgb);
    expectPixel(result.p3, swatch.p3);
  });

  it("encodes a native frame for display-p3", async () => {
    const result = await client.eval<
      Record<string, never>,
      | { kind: "skip"; reason: string }
      | { kind: "fail"; reason: string }
      | { kind: "ok"; srgb: number[]; p3: number[] }
    >(({ device }) => {
      const NATIVE_IMPORT = [
        "shared-texture-memory-iosurface",
        "shared-texture-memory-ahardware-buffer",
      ];
      if (
        !NATIVE_IMPORT.some((feature) =>
          device.features.has(feature as GPUFeatureName),
        )
      ) {
        return {
          kind: "skip",
          reason: "native frame import is unavailable on this device",
        };
      }
      if (typeof RNWebGPU?.createTestVideoFrame !== "function") {
        return {
          kind: "skip",
          reason: "createTestVideoFrame is unavailable",
        };
      }
      const size = 64;
      const copy = (colorSpace: PredefinedColorSpace) => {
        const frame = RNWebGPU.createTestVideoFrame(size, size);
        const texture = device.createTexture({
          size: [size, size],
          format: "rgba8unorm",
          usage:
            GPUTextureUsage.RENDER_ATTACHMENT |
            GPUTextureUsage.COPY_SRC |
            GPUTextureUsage.TEXTURE_BINDING,
        });
        try {
          device.queue.copyExternalImageToTexture(
            { source: frame },
            { texture, colorSpace },
            [size, size],
          );
        } catch (e) {
          frame.release();
          texture.destroy();
          return Promise.reject(e);
        }
        frame.release();
        const bytesPerRow = 256;
        const buffer = device.createBuffer({
          size: bytesPerRow * size,
          usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
        });
        const encoder = device.createCommandEncoder();
        encoder.copyTextureToBuffer({ texture }, { buffer, bytesPerRow }, [
          size,
          size,
        ]);
        device.queue.submit([encoder.finish()]);
        return buffer.mapAsync(GPUMapMode.READ).then(() => {
          // Right edge of the first row is the red end of the test gradient.
          const offset = 63 * 4;
          const pixel = Array.from(
            new Uint8Array(buffer.getMappedRange()).slice(offset, offset + 4),
          );
          buffer.unmap();
          buffer.destroy();
          texture.destroy();
          return pixel;
        });
      };
      return copy("srgb")
        .then((srgb) =>
          copy("display-p3").then((p3) => ({
            kind: "ok" as const,
            srgb,
            p3,
          })),
        )
        .catch((e) => ({
          kind: "fail" as const,
          reason: `${(e as Error).message ?? e}`,
        }));
    });

    if (result.kind === "skip") {
      console.warn(`[CopyExternalImageColorSpace] skipped: ${result.reason}`);
      return;
    }
    if (result.kind === "fail") {
      throw new Error(result.reason);
    }
    expect(result.p3).not.toEqual(result.srgb);
  });
});
