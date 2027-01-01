import { checkImage, client, encodeImage, fixtureUrl } from "./setup";

// createImageBitmap options beyond premultiplyAlpha (which is covered by
// ImageBitmapAlpha.spec.ts): the crop-rect overload, resizeWidth/resizeHeight,
// imageOrientation, and colorSpaceConversion.
//
// Crop, resize and flipY now run on every client. The snapshots were written
// by Chrome; the node polyfill and the native path both reproduce them (crop
// and flip exactly, resize within pixelmatch tolerance).
// colorSpaceConversion is still browser-only, so those two cases stay skipped
// on iOS and Android.
const identitySnapshot = "assets/opaque-gradient.png";

interface OptionsCase {
  name: string;
  cropRect?: [number, number, number, number];
  options?: ImageBitmapOptions;
  referenceSnapshot: string;
}

const cases: OptionsCase[] = [
  {
    name: "crop",
    cropRect: [8, 4, 16, 24],
    referenceSnapshot: "snapshots/image-bitmap-options-crop.png",
  },
  {
    name: "resize down",
    options: { resizeWidth: 16, resizeHeight: 16 },
    referenceSnapshot: "snapshots/image-bitmap-options-resize-down.png",
  },
  {
    name: "resize up",
    options: { resizeWidth: 64, resizeHeight: 48 },
    referenceSnapshot: "snapshots/image-bitmap-options-resize-up.png",
  },
  {
    name: "crop and resize",
    cropRect: [8, 4, 16, 24],
    options: { resizeWidth: 32, resizeHeight: 32 },
    referenceSnapshot: "snapshots/image-bitmap-options-crop-resize.png",
  },
  {
    name: "imageOrientation flipY",
    options: { imageOrientation: "flipY" },
    referenceSnapshot: "snapshots/image-bitmap-options-flip.png",
  },
  {
    // No EXIF data in a PNG, so "from-image" must behave like the identity.
    name: "imageOrientation from-image",
    options: { imageOrientation: "from-image" },
    referenceSnapshot: identitySnapshot,
  },
];

const runCase = (
  fileName: string,
  cropRect: [number, number, number, number] | null,
  options: ImageBitmapOptions | null,
) =>
  client.eval(
    ({ device, url, cropRect: rect, options: bitmapOptions }) => {
      return fetch(url)
        .then((response) => response.blob())
        .then((blob) =>
          rect === null
            ? createImageBitmap(blob, bitmapOptions ?? undefined)
            : createImageBitmap(
                blob,
                rect[0],
                rect[1],
                rect[2],
                rect[3],
                bitmapOptions ?? undefined,
              ),
        )
        .then((bitmap) => {
          const { width, height } = bitmap;
          const texture = device.createTexture({
            size: [width, height],
            format: "rgba8unorm",
            usage:
              GPUTextureUsage.COPY_DST |
              GPUTextureUsage.COPY_SRC |
              GPUTextureUsage.RENDER_ATTACHMENT,
          });
          device.queue.copyExternalImageToTexture(
            { source: bitmap },
            { texture },
            [width, height],
          );

          const bytesPerRow = Math.ceil((width * 4) / 256) * 256;
          const output = device.createBuffer({
            size: bytesPerRow * height,
            usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
          });
          const encoder = device.createCommandEncoder();
          encoder.copyTextureToBuffer(
            { texture },
            { buffer: output, bytesPerRow },
            [width, height],
          );
          device.queue.submit([encoder.finish()]);

          return output.mapAsync(GPUMapMode.READ).then(() => {
            const mapped = new Uint8Array(output.getMappedRange());
            const data: number[] = [];
            for (let y = 0; y < height; y++) {
              for (let i = 0; i < width * 4; i++) {
                data.push(mapped[y * bytesPerRow + i]);
              }
            }
            output.unmap();
            output.destroy();
            texture.destroy();
            bitmap.close();
            return { data, width, height, format: "rgba8unorm" };
          });
        });
    },
    {
      url: fixtureUrl(fileName),
      cropRect,
      options,
    },
  );

describe("createImageBitmap options", () => {
  it.each(cases)("$name", async ({ cropRect, options, referenceSnapshot }) => {
    const result = await runCase(
      "opaque-gradient.png",
      cropRect ?? null,
      options ?? null,
    );
    checkImage(encodeImage(result), referenceSnapshot);
  });

  // The cases below check exact pixels: checkImage's default tolerance of 200
  // pixels is most of an image this small. stripes.png is 64x8, opaque black
  // with a white column every 8 pixels, so a filter that skips source pixels
  // gives a different result from one that does not. The node polyfill only
  // implements what the snapshots above need, so it is left out.
  const redRow = (result: { data: number[]; width: number }) =>
    Array.from({ length: result.width }, (_, x) => result.data[x * 4]);

  it("resizeQuality pixelated repeats source pixels", async () => {
    if (client.OS === "node") {
      return;
    }
    const result = await runCase("stripes.png", null, {
      resizeWidth: 128,
      resizeHeight: 16,
      resizeQuality: "pixelated",
    });
    expect([result.width, result.height]).toEqual([128, 16]);
    expect(redRow(result)).toEqual(
      Array.from({ length: 128 }, (_, x) => (x % 16 < 2 ? 255 : 0)),
    );
  });

  it("a large reduction averages the pixels it covers", async () => {
    // The web leaves the filter to the browser.
    if (client.OS !== "ios" && client.OS !== "android") {
      return;
    }
    const result = await runCase("stripes.png", null, {
      resizeWidth: 8,
      resizeHeight: 1,
    });
    expect([result.width, result.height]).toEqual([8, 1]);
    // One white pixel in eight.
    expect(redRow(result)).toEqual(new Array(8).fill(32));
  });

  it("a crop outside of the image is transparent black", async () => {
    if (client.OS === "node") {
      return;
    }
    const result = await runCase("stripes.png", [-2, 0, 4, 1], null);
    expect([result.width, result.height]).toEqual([4, 1]);
    expect(Array.from(result.data)).toEqual([
      0, 0, 0, 0, 0, 0, 0, 0, 255, 255, 255, 255, 0, 0, 0, 255,
    ]);
  });

  it("rejects invalid sizes", async () => {
    if (client.OS === "node") {
      return;
    }
    const names = await client.eval(
      ({ url }) =>
        fetch(url)
          .then((response) => response.blob())
          .then((blob) => {
            const errorName = (decode: () => Promise<ImageBitmap>) =>
              decode().then(
                () => "resolved",
                (error: Error) => error.name,
              );
            return Promise.all([
              errorName(() => createImageBitmap(blob, 0, 0, 0, 4)),
              errorName(() => createImageBitmap(blob, 0, 0, 4, 0)),
              errorName(() => createImageBitmap(blob, { resizeWidth: 0 })),
              errorName(() => createImageBitmap(blob, { resizeHeight: 0 })),
              errorName(() => createImageBitmap(blob, { resizeWidth: NaN })),
              errorName(() => createImageBitmap(blob, { resizeWidth: -1 })),
              errorName(() =>
                createImageBitmap(blob, { resizeHeight: 4294967296 }),
              ),
            ]);
          }),
      { url: fixtureUrl("stripes.png") },
    );
    expect(names).toEqual([
      "RangeError",
      "RangeError",
      "InvalidStateError",
      "InvalidStateError",
      "TypeError",
      "TypeError",
      "TypeError",
    ]);
  });

  it("rejects crops and sizes beyond the native limits", async () => {
    // The web wraps an out of range crop instead, and has limits of its own.
    if (client.OS !== "ios" && client.OS !== "android") {
      return;
    }
    const errors = await client.eval(
      ({ url }) =>
        fetch(url)
          .then((response) => response.blob())
          .then((blob) => {
            const failure = (decode: () => Promise<ImageBitmap>) =>
              decode().then(
                () => "resolved",
                (error: Error) => `${error.name}: ${error.message}`,
              );
            return Promise.all([
              failure(() => createImageBitmap(blob, Infinity, 0, 4, 4)),
              failure(() => createImageBitmap(blob, 0, 0, 2147483648, 4)),
              // width * height * 4 is 2^64, which wraps to 0.
              failure(() =>
                createImageBitmap(blob, {
                  resizeWidth: 2147483648,
                  resizeHeight: 2147483648,
                }),
              ),
              failure(() => createImageBitmap(blob, 0, 0, 65536, 1)),
            ]);
          }),
      { url: fixtureUrl("stripes.png") },
    );
    expect(errors).toEqual([
      expect.stringMatching(/^TypeError: /),
      expect.stringMatching(/^TypeError: /),
      expect.stringContaining("is too large"),
      expect.stringContaining("is too large"),
    ]);
  });

  // colorSpaceConversion on a Display-P3 tagged PNG (generated by Chrome, so
  // the profile chunk is exactly what a browser produces). "none" must return
  // the raw encoded values, which is also what pngjs decodes the asset to, so
  // the baseline is the asset itself. "default" converts P3 to sRGB and only
  // the browser implements that, so it runs against a Chrome-written snapshot
  // on the reference client only. Native behavior is currently inconsistent
  // between the straight-alpha (Core Image, unmanaged) and premultiplied
  // (CoreGraphics, device RGB) decode paths; these cases are skipped there
  // until that behavior is measured on-device and pinned down.
  it("colorSpaceConversion none returns raw pixel values", async () => {
    if (client.OS !== "web" && client.OS !== "node") {
      return;
    }
    const result = await runCase("p3-gradient.png", null, {
      colorSpaceConversion: "none",
    });
    checkImage(encodeImage(result), "assets/p3-gradient.png");
  });

  it("colorSpaceConversion default converts to sRGB", async () => {
    if (client.OS !== "web") {
      return;
    }
    const result = await runCase("p3-gradient.png", null, {
      colorSpaceConversion: "default",
    });
    checkImage(
      encodeImage(result),
      "snapshots/image-bitmap-options-p3-default.png",
    );
  });
});
