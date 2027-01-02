/* eslint-disable @typescript-eslint/no-explicit-any */

import fs from "fs";
import path from "path";
import type { Server as HTTPServer } from "http";

import puppeteer from "puppeteer";
import { PNG } from "pngjs";
import pixelmatch from "pixelmatch";
import { mat4, vec3, mat3 } from "wgpu-matrix";
import type { Server, WebSocket } from "ws";
import type { Browser, Page } from "puppeteer";

import type { GPUOffscreenCanvas } from "../Offscreen";
import type { CanvasRef, GpuMemory } from "../types";

import { cubeVertexArray } from "./components/cube";
import { redFragWGSL, triangleVertWGSL } from "./components/triangle";
import { DEBUG, NODE_WEBGPU, REFERENCE, TEST_SERVER_PORT } from "./config";
import type { Channel } from "./components/Channel";

jest.setTimeout(180 * 1000);

type TestOS = "ios" | "android" | "web" | "node";

declare global {
  var testServer: Server;
  var testFixtureServer: HTTPServer;
  var testClient: WebSocket;
  // The calls to the app that said hello last (see Channel).
  var testChannel: Channel | undefined;
  var testOS: TestOS;
  var testArch: "paper" | "fabric";
  var testHost: string;
}

interface GPUTestingContext {
  gpu: GPU;
  device: GPUDevice;
  shaders: {
    triangleVertWGSL: string;
    redFragWGSL: string;
  };
  urls: {
    fTexture: string;
  };
  assets: {
    cubeVertexArray: Float32Array;
    di3D: ImageData;
    moon: ImageData;
    saturn: ImageData;
  };
  ctx: GPUCanvasContext;
  canvas: GPUOffscreenCanvas;
  // Native app harness only: the JS offscreen constructor, which is not a
  // global. See Offscreen.spec.ts.
  GPUOffscreenCanvas?: typeof GPUOffscreenCanvas;
  // Native app harness only (undefined on web/node): hammers the given device
  // from a dedicated worklet runtime while the caller uses it from JS, to
  // exercise Dawn's implicit device synchronization across threads.
  workletDeviceStress?: (
    device: GPUDevice,
  ) => Promise<{ jsOk: boolean; workletOk: boolean }>;
  // Native app harness only: helpers for the worklet serializer spec
  // (WorkletSerialization.spec.ts), see
  // apps/example/src/components/workletSerialization.ts.
  workletSerialization?: {
    gpuMemory: (device: GPUDevice) => Promise<GpuMemory | null>;
    foreignNativeStateObject: () => object;
    roundTripBuffer: (buffer: GPUBuffer) => Promise<{
      size: number;
      label: string;
      isGPUBuffer: boolean;
      sameObjectBack: boolean;
      error?: string;
    }>;
    roundTripImageBitmap: (bitmap: ImageBitmap) => Promise<{
      width: number;
      height: number;
      isImageBitmap: boolean;
      sameObjectBack: boolean;
      error?: string;
    }>;
    roundTripCanvas: (canvas: { width: number }) => Promise<{
      width: number;
      sameObjectBack: boolean;
      error?: string;
    }>;
    captureForeign: (
      value: object,
    ) => Promise<{ threw: boolean; message: string; typeOnWorklet: string }>;
    installsConstructors: (device: GPUDevice) => Promise<{
      renderBundleEncoder: string;
      passIsComputePassEncoder: boolean;
      passIsRenderBundleEncoder: boolean;
      stableIdentity: boolean;
      error?: string;
    }>;
  };
  // Native app harness only: the flags as the package exports them
  // (src/constants.ts), next to the globals of the same name.
  exportedFlags?: {
    GPUBufferUsage: typeof GPUBufferUsage;
    GPUColorWrite: typeof GPUColorWrite;
    GPUMapMode: typeof GPUMapMode;
    GPUShaderStage: typeof GPUShaderStage;
    GPUTextureUsage: typeof GPUTextureUsage;
  };
  // Native app harness only: a mounted probe view for the
  // drawElementImageToTexture spec (its React tag, its size in points and the
  // device pixel ratio). See apps/example/src/Tests.tsx.
  views?: {
    canvas: CanvasRef | null;
    probe: number | null;
    probeSize: number;
    pixelRatio: number;
  };
  // Native app harness only: Skia's Graphite device wrapped with
  // importDevice(), or null when Skia has no GPU. See ImportDevice.spec.ts
  // and apps/example/src/Tests.tsx.
  importSkiaDevice?: () => GPUDevice | null;
  mat4: typeof mat4;
  vec3: typeof vec3;
  mat3: typeof mat3;
}

type Ctx = Record<string, unknown>;

type JSONValue =
  { [key: string]: JSONValue } | JSONValue[] | number | string | boolean | null;

interface TestingClient {
  eval<C = Ctx, R = JSONValue>(
    fn: (ctx: GPUTestingContext & C) => R | Promise<R>,
    ctx?: C,
  ): Promise<R>;
  OS: TestOS;
  arch: "paper" | "fabric";
  init(): Promise<void>;
  dispose(): Promise<void>;
}

export let client: TestingClient;

beforeAll(async () => {
  if (REFERENCE) {
    client = new ReferenceTestingClient();
  } else if (NODE_WEBGPU) {
    client = new NodeTestingClient();
  } else {
    client = new RemoteTestingClient();
  }
  await client.init();
});

afterAll(async () => {
  await client.dispose();
});

class RemoteTestingClient implements TestingClient {
  readonly OS = global.testOS;
  readonly arch = global.testArch;

  eval<C = Ctx, R = JSONValue>(
    fn: (ctx: GPUTestingContext & C) => R | Promise<R>,
    context?: C,
  ): Promise<R> {
    const ctx = this.prepareContext(context ?? {});
    return this.channel.call<R>("eval", { code: fn.toString(), ctx });
  }

  private get channel() {
    if (global.testChannel === undefined) {
      throw new Error("Client is not connected. Did you call init?");
    }
    return global.testChannel;
  }

  private prepareContext<C extends Ctx>(context?: C): C {
    const ctx: any = {};
    if (context) {
      for (const [key, value] of Object.entries(context)) {
        ctx[key] = value;
      }
    }
    return ctx;
  }
  async init() {}
  async dispose() {}
}

class ReferenceTestingClient implements TestingClient {
  readonly OS = "web";
  readonly arch = "paper";

  private browser: Browser | null = null;
  private page: Page | null = null;

  async eval<C = Ctx, R = JSONValue>(
    fn: (ctx: GPUTestingContext & C) => R | Promise<R>,
    ctx?: C,
  ): Promise<R> {
    if (!this.page) {
      throw new Error("RemoteSurface not initialized");
    }
    const fTexturePath = path.join(
      __dirname,
      "../../../../apps/example/src/assets/f.png",
    );
    const fTextureData = fs.readFileSync(fTexturePath);
    const fTextureBase64 = `data:image/png;base64,${fTextureData.toString("base64")}`;
    const source = `(async function Main(){
    var global = window;  
    const r = () => {${fs.readFileSync(path.join(__dirname, "../../../../node_modules/wgpu-matrix/dist/3.x/wgpu-matrix.js"), "utf8")} };
      r();
      const { mat4, vec3, mat3 } = window.wgpuMatrix;
      const { device, adapter, gpu, cubeVertexArray, triangleVertWGSL, redFragWGSL, di3D, saturn, moon } = window;
      class DrawingContext {
        constructor(device, width, height) {
            this.device = device;
            this.width = width;
            this.height = height;
            const bytesPerRow = this.width * 4;
            this.texture = device.createTexture({
                size: [width, height],
                format: gpu.getPreferredCanvasFormat(),
                usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
            });
            this.buffer = device.createBuffer({
                size: bytesPerRow * this.height,
                usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
            });
        }
        getCurrentTexture() {
            return this.texture;
        }

        get canvas() {
          return {
            width: this.width,
            height: this.height,
          };
        }

        getImageData() {
            const commandEncoder = this.device.createCommandEncoder();
            const bytesPerRow = this.width * 4;
            commandEncoder.copyTextureToBuffer({ texture: this.texture }, { buffer: this.buffer, bytesPerRow }, [this.width, this.height]);
            this.device.queue.submit([commandEncoder.finish()]);

            return this.buffer.mapAsync(GPUMapMode.READ).then(() => {
              const arrayBuffer = this.buffer.getMappedRange();
              const uint8Array = new Uint8Array(arrayBuffer);
              const data = Array.from(uint8Array);
              this.buffer.unmap();
              return {
                data,
                width: this.width,
                height: this.height,
                format: gpu.getPreferredCanvasFormat(),
              };
            });
        }
    } 

      const ctx = new DrawingContext(device, 1024, 1024);
      return (${fn.toString()})({
        device, adapter, gpu,
        urls: {
          fTexture: "${fTextureBase64}"
        },
        assets: {
          cubeVertexArray,
          di3D,
          moon,
          saturn,
        },
        shaders: {
          triangleVertWGSL,
          redFragWGSL,
        },
        ctx,
        canvas: {
          getImageData: ctx.getImageData.bind(ctx),
          width: ctx.width,
          height: ctx.height,
        },
        mat4,
        vec3,
        mat3,
        ...${JSON.stringify(ctx || {})}
      });
    })();`;
    const data = await this.page.evaluate(source);
    return data as R;
  }

  async init() {
    const browser = await puppeteer.launch({
      headless: !DEBUG,
      args: ["--enable-unsafe-webgpu"],
    });
    const page = await browser.newPage();
    page.on("console", (msg) => console.log(msg.text()));
    page.on("pageerror", (error) => {
      console.error(error instanceof Error ? error.message : String(error));
    });
    await page
      .goto("chrome://gpu", {
        waitUntil: "networkidle0",
        timeout: 20 * 60 * 1000,
      })
      .catch((e) => console.log(e));
    await page.waitForNetworkIdle();
    const di3D = decodeImage(
      path.join(__dirname, "../../../../apps/example/src/assets/Di-3d.png"),
    );
    const moon = decodeImage(
      path.join(__dirname, "../../../../apps/example/src/assets/moon.png"),
    );
    const saturn = decodeImage(
      path.join(__dirname, "../../../../apps/example/src/assets/saturn.png"),
    );
    await page.evaluate(
      `
(async () => {
  window.gpu = navigator.gpu;
  if (!gpu) {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl');
    throw new Error("WebGPU is not available. WebGL: " + !!(gl && gl instanceof WebGLRenderingContext));
  }
  window.adapter = await gpu.requestAdapter();
  if (!adapter) {
    throw new Error("No adapter");
  }
  window.RNWebGPU = {
    DecodeToUTF8: (data) => {
      return new TextDecoder().decode(data);
    }
  };
  window.device = await adapter.requestDevice();
  window.cubeVertexArray = new Float32Array(${JSON.stringify(Array.from(cubeVertexArray))});
  window.triangleVertWGSL = \`${triangleVertWGSL}\`;
  window.redFragWGSL = \`${redFragWGSL}\`;
  const rawDi3D = ${JSON.stringify(di3D)};
  window.di3D = new ImageData(
    new Uint8ClampedArray(rawDi3D.data),
    rawDi3D.width,
    rawDi3D.height
  );
  const rawMoon = ${JSON.stringify(moon)};
  window.moon = new ImageData(
    new Uint8ClampedArray(rawMoon.data),
    rawMoon.width,
    rawMoon.height
  );
  const rawSaturn = ${JSON.stringify(saturn)};
  window.saturn = new ImageData(
    new Uint8ClampedArray(rawSaturn.data),
    rawSaturn.width,
    rawSaturn.height
  );
})();
      `,
    );
    this.browser = browser;
    this.page = page;
  }
  async dispose() {
    if (this.browser && !DEBUG) {
      // Awaited: jest fails the run when the page logs after the tests.
      await this.browser.close();
    }
  }
}

// Offscreen render target mirroring the DrawingContext the reference client
// injects into the Chrome page: getCurrentTexture() returns a plain texture
// and getImageData() reads it back through a mapped buffer.
class NodeDrawingContext {
  private texture: GPUTexture;
  private buffer: GPUBuffer;

  constructor(
    private device: GPUDevice,
    private format: GPUTextureFormat,
    readonly width: number,
    readonly height: number,
  ) {
    this.texture = device.createTexture({
      size: [width, height],
      format,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    this.buffer = device.createBuffer({
      size: width * 4 * height,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
  }

  get canvas() {
    return { width: this.width, height: this.height };
  }

  getCurrentTexture() {
    return this.texture;
  }

  async getImageData(): Promise<BitmapData> {
    const commandEncoder = this.device.createCommandEncoder();
    const bytesPerRow = this.width * 4;
    commandEncoder.copyTextureToBuffer(
      { texture: this.texture },
      { buffer: this.buffer, bytesPerRow },
      [this.width, this.height],
    );
    this.device.queue.submit([commandEncoder.finish()]);
    await this.buffer.mapAsync(GPUMapMode.READ);
    const data = Array.from(new Uint8Array(this.buffer.getMappedRange()));
    this.buffer.unmap();
    return {
      data,
      width: this.width,
      height: this.height,
      format: this.format,
    };
  }
}

class NodeTestingClient implements TestingClient {
  readonly OS = "node" as const;
  readonly arch = "paper" as const;

  private gpu: GPU | null = null;
  private device: GPUDevice | null = null;

  async eval<C = Ctx, R = JSONValue>(
    fn: (ctx: GPUTestingContext & C) => R | Promise<R>,
    ctx?: C,
  ): Promise<R> {
    if (!this.gpu || !this.device) {
      throw new Error("NodeTestingClient not initialized. Did you call init?");
    }
    const { gpu } = this;
    const { device } = this;
    const drawingContext = new NodeDrawingContext(
      device,
      gpu.getPreferredCanvasFormat(),
      1024,
      1024,
    );
    const fTexturePath = path.join(
      __dirname,
      "../../../../apps/example/src/assets/f.png",
    );
    const fTextureBase64 = `data:image/png;base64,${fs.readFileSync(fTexturePath).toString("base64")}`;
    const toImageData = (relPath: string) => {
      const bitmap = decodeImage(relPath);
      // Node has no ImageData constructor; a structurally compatible object
      // is enough for writeTexture-based tests.
      return {
        data: new Uint8ClampedArray(bitmap.data),
        width: bitmap.width,
        height: bitmap.height,
        colorSpace: "srgb",
      } as ImageData;
    };
    const base = {
      gpu,
      device,
      shaders: { triangleVertWGSL, redFragWGSL },
      urls: { fTexture: fTextureBase64 },
      assets: {
        cubeVertexArray,
        di3D: toImageData("../../../../apps/example/src/assets/Di-3d.png"),
        moon: toImageData("../../../../apps/example/src/assets/moon.png"),
        saturn: toImageData("../../../../apps/example/src/assets/saturn.png"),
      },
      ctx: drawingContext as unknown as GPUCanvasContext,
      canvas: {
        width: drawingContext.width,
        height: drawingContext.height,
        getImageData: () => drawingContext.getImageData(),
      } as unknown as GPUOffscreenCanvas,
      mat4,
      vec3,
      mat3,
    };
    return fn(Object.assign(base, ctx) as GPUTestingContext & C);
  }

  async init() {
    // Load the prebuilt dawn.node binary directly: the package's index.js is
    // ESM-only (import.meta), which jest's CommonJS transform cannot load.
    const arch = process.platform === "darwin" ? "universal" : process.arch;
    const { create, globals } = require(
      `webgpu/dist/${process.platform}-${arch}.dawn.node`,
    ) as {
      create: (flags: string[]) => GPU;
      globals: Record<string, unknown>;
    };
    // Expose GPUBufferUsage, GPUTextureUsage, GPUMapMode, ... to test code.
    Object.assign(globalThis, globals);
    (globalThis as Record<string, unknown>).RNWebGPU = {
      DecodeToUTF8: (data: NodeJS.ArrayBufferView) =>
        new TextDecoder().decode(data),
    };
    // Same instance-level toggles as the native runtime (see GPU.cpp).
    this.gpu = create([
      "enable-dawn-features=allow_unsafe_apis,expose_wgsl_experimental_features",
    ]);
    const adapter = await this.gpu.requestAdapter();
    if (!adapter) {
      throw new Error("dawn.node returned no WebGPU adapter");
    }
    this.device = await adapter.requestDevice();
    this.installWebPolyfills(this.device);
  }

  // dawn.node implements the core WebGPU API but none of the web-platform
  // image machinery, so provide the minimal pieces the specs rely on.
  private installWebPolyfills(device: GPUDevice) {
    // Same integer arithmetic as ImageBitmap::convertAlpha (ImageBitmap.h),
    // so this client is a bit-exact reference for the native conversion.
    const convertAlpha = (
      data: Uint8Array | Uint8ClampedArray,
      sourcePremultiplied: boolean,
      destinationPremultiplied: boolean,
    ) => {
      if (sourcePremultiplied === destinationPremultiplied) {
        return;
      }
      for (let i = 0; i + 3 < data.length; i += 4) {
        const alpha = data[i + 3];
        for (let channel = 0; channel < 3; channel++) {
          const value = data[i + channel];
          if (destinationPremultiplied) {
            data[i + channel] = Math.floor((value * alpha + 127) / 255);
          } else if (alpha === 0) {
            data[i + channel] = 0;
          } else {
            data[i + channel] = Math.min(
              255,
              Math.floor((value * 255 + (alpha >> 1)) / alpha),
            );
          }
        }
      }
    };
    const srgbEncodedToLinear = (encoded: number) =>
      encoded <= 0.04045 ? encoded / 12.92 : ((encoded + 0.055) / 1.055) ** 2.4;
    const linearToSrgbEncoded = (linear: number) => {
      const value = Math.max(linear, 0);
      return value <= 0.0031308
        ? 12.92 * value
        : 1.055 * value ** (1 / 2.4) - 0.055;
    };
    const encodeChannel = (encoded: number) =>
      Math.round(Math.min(1, Math.max(0, encoded)) * 255);
    const convertSrgbToDisplayP3 = (
      data: Uint8Array | Uint8ClampedArray,
      sourcePremultiplied: boolean,
      destinationPremultiplied: boolean,
    ) => {
      for (let i = 0; i + 3 < data.length; i += 4) {
        const alpha = data[i + 3];
        const channels = [0, 1, 2].map((channel) => {
          let value = data[i + channel];
          if (sourcePremultiplied) {
            value =
              alpha === 0
                ? 0
                : Math.min(
                    255,
                    Math.floor((value * 255 + (alpha >> 1)) / alpha),
                  );
          }
          return value / 255;
        });
        const lr = srgbEncodedToLinear(channels[0]);
        const lg = srgbEncodedToLinear(channels[1]);
        const lb = srgbEncodedToLinear(channels[2]);
        const p3 = [
          linearToSrgbEncoded(
            0.8225927346396333 * lr + 0.17753395391498755 * lg,
          ),
          linearToSrgbEncoded(
            0.033199600522200376 * lr + 0.9667835234236242 * lg,
          ),
          linearToSrgbEncoded(
            0.017085348870511323 * lr +
              0.07239574060106226 * lg +
              0.9103014761902454 * lb,
          ),
        ];
        for (let channel = 0; channel < 3; channel++) {
          let value = encodeChannel(p3[channel]);
          if (destinationPremultiplied) {
            value = Math.floor((value * alpha + 127) / 255);
          }
          data[i + channel] = value;
        }
      }
    };
    interface RawImage {
      data: Uint8ClampedArray;
      width: number;
      height: number;
    }
    const crop = (
      image: RawImage,
      sx: number,
      sy: number,
      sw: number,
      sh: number,
    ): RawImage => {
      const data = new Uint8ClampedArray(sw * sh * 4);
      for (let y = 0; y < sh; y++) {
        const from = ((sy + y) * image.width + sx) * 4;
        data.set(image.data.subarray(from, from + sw * 4), y * sw * 4);
      }
      return { data, width: sw, height: sh };
    };
    // Bilinear resampling with edge clamp; browsers use comparable filtering
    // for the default resizeQuality, and the specs compare with pixelmatch
    // tolerance rather than bit-exactly.
    const resize = (
      image: RawImage,
      width: number,
      height: number,
    ): RawImage => {
      const data = new Uint8ClampedArray(width * height * 4);
      for (let y = 0; y < height; y++) {
        const srcY = Math.min(
          image.height - 1,
          Math.max(0, ((y + 0.5) * image.height) / height - 0.5),
        );
        const y0 = Math.floor(srcY);
        const y1 = Math.min(image.height - 1, y0 + 1);
        const fy = srcY - y0;
        for (let x = 0; x < width; x++) {
          const srcX = Math.min(
            image.width - 1,
            Math.max(0, ((x + 0.5) * image.width) / width - 0.5),
          );
          const x0 = Math.floor(srcX);
          const x1 = Math.min(image.width - 1, x0 + 1);
          const fx = srcX - x0;
          for (let channel = 0; channel < 4; channel++) {
            const top =
              image.data[(y0 * image.width + x0) * 4 + channel] * (1 - fx) +
              image.data[(y0 * image.width + x1) * 4 + channel] * fx;
            const bottom =
              image.data[(y1 * image.width + x0) * 4 + channel] * (1 - fx) +
              image.data[(y1 * image.width + x1) * 4 + channel] * fx;
            data[(y * width + x) * 4 + channel] = Math.round(
              top * (1 - fy) + bottom * fy,
            );
          }
        }
      }
      return { data, width, height };
    };
    const flipVertically = (image: RawImage): RawImage => {
      const rowSize = image.width * 4;
      const data = new Uint8ClampedArray(image.data.length);
      for (let y = 0; y < image.height; y++) {
        data.set(
          image.data.subarray(y * rowSize, (y + 1) * rowSize),
          (image.height - 1 - y) * rowSize,
        );
      }
      return { ...image, data };
    };
    interface PolyfillImageBitmapOptions {
      premultiplyAlpha?: string;
      imageOrientation?: string;
      resizeWidth?: number;
      resizeHeight?: number;
    }
    const decodePng = (
      bytes: Uint8Array,
      cropRect: number[] | undefined,
      options: PolyfillImageBitmapOptions | undefined,
    ) => {
      const png = PNG.sync.read(
        Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength),
      );
      // Spec processing order: crop, then resize, then orientation, then
      // the requested alpha representation. pngjs ignores embedded color
      // profiles, so this decoder behaves like colorSpaceConversion "none".
      let image: RawImage = {
        data: new Uint8ClampedArray(png.data),
        width: png.width,
        height: png.height,
      };
      if (cropRect !== undefined) {
        image = crop(image, cropRect[0], cropRect[1], cropRect[2], cropRect[3]);
      }
      if (
        options?.resizeWidth !== undefined ||
        options?.resizeHeight !== undefined
      ) {
        image = resize(
          image,
          options.resizeWidth ?? image.width,
          options.resizeHeight ?? image.height,
        );
      }
      if (options?.imageOrientation === "flipY") {
        image = flipVertically(image);
      }
      // Like the native implementation, "default" premultiplies.
      const premultiplied = options?.premultiplyAlpha !== "none";
      convertAlpha(image.data, false, premultiplied);
      const bitmap = {
        data: image.data,
        width: image.width,
        height: image.height,
        premultiplied,
        // Mirror the native ImageBitmap: close() releases the pixels and
        // zeroes the dimensions.
        close() {
          bitmap.data = new Uint8ClampedArray(0);
          bitmap.width = 0;
          bitmap.height = 0;
        },
      };
      return bitmap;
    };
    (globalThis as Record<string, unknown>).createImageBitmap = async (
      source: unknown,
      ...rest: unknown[]
    ) => {
      // Both overloads: (source, options?) and (source, sx, sy, sw, sh,
      // options?).
      const cropRect =
        typeof rest[0] === "number"
          ? (rest.slice(0, 4) as number[])
          : undefined;
      const options = (cropRect !== undefined ? rest[4] : rest[0]) as
        PolyfillImageBitmapOptions | undefined;
      if (source instanceof ArrayBuffer) {
        return decodePng(new Uint8Array(source), cropRect, options);
      }
      if (ArrayBuffer.isView(source)) {
        return decodePng(
          new Uint8Array(source.buffer, source.byteOffset, source.byteLength),
          cropRect,
          options,
        );
      }
      if (typeof Blob !== "undefined" && source instanceof Blob) {
        return decodePng(
          new Uint8Array(await source.arrayBuffer()),
          cropRect,
          options,
        );
      }
      if (
        source !== null &&
        typeof source === "object" &&
        "data" in source &&
        "width" in source
      ) {
        // Already an ImageData-like object (e.g. one of the test assets).
        // Left untagged so the copy shim writes its bytes through unchanged.
        return source;
      }
      throw new Error("createImageBitmap polyfill: unsupported source");
    };
    // copyExternalImageToTexture expects an ImageBitmap; route the raw RGBA
    // bytes of our ImageData-like sources through writeTexture instead,
    // honoring flipY and the alpha representations on both sides.
    Object.defineProperty(device.queue, "copyExternalImageToTexture", {
      configurable: true,
      value: (
        source: {
          source: {
            data: Uint8ClampedArray;
            width: number;
            height: number;
            premultiplied?: boolean;
          };
          origin?: number[] | { x?: number; y?: number };
          flipY?: boolean;
        },
        destination: GPUTexelCopyTextureInfo & {
          premultipliedAlpha?: boolean;
          colorSpace?: PredefinedColorSpace;
        },
        copySize: GPUExtent3DStrict,
      ) => {
        const { data, width, height, premultiplied } = source.source;
        // Both origin and copySize accept the sequence and dictionary forms.
        const origin = source.origin ?? {};
        const originX = (Array.isArray(origin) ? origin[0] : origin.x) ?? 0;
        const originY = (Array.isArray(origin) ? origin[1] : origin.y) ?? 0;
        const extent = Array.isArray(copySize)
          ? {
              width: copySize[0],
              height: copySize[1],
              depthOrArrayLayers: copySize[2],
            }
          : (copySize as GPUExtent3DDictStrict);
        const copyWidth = extent.width;
        const copyHeight = extent.height ?? 1;
        const copyDepth = extent.depthOrArrayLayers ?? 1;
        if (originX < 0 || originY < 0) {
          throw new Error(
            "The source origin must be a non-negative integer coordinate.",
          );
        }
        if (
          originX + copyWidth > width ||
          originY + copyHeight > height ||
          copyDepth > 1
        ) {
          throw new Error("The source copy region is outside the ImageBitmap.");
        }

        const sourceRowSize = width * 4;
        let rowSize = sourceRowSize;
        let bytes = new Uint8Array(
          data.buffer as ArrayBuffer,
          data.byteOffset,
          data.byteLength,
        );
        const flipY = source.flipY === true;
        // Untagged sources (raw test assets) are copied through unchanged.
        const needsConversion =
          premultiplied !== undefined &&
          premultiplied !== (destination.premultipliedAlpha === true);
        const destinationDisplayP3 = destination.colorSpace === "display-p3";
        if (
          originX !== 0 ||
          originY !== 0 ||
          flipY ||
          needsConversion ||
          destinationDisplayP3
        ) {
          rowSize = copyWidth * 4;
          const staged = new Uint8Array(rowSize * copyHeight);
          for (let row = 0; row < copyHeight; row++) {
            const sourceRow = originY + (flipY ? copyHeight - 1 - row : row);
            const sourceOffset = sourceRow * sourceRowSize + originX * 4;
            staged.set(
              bytes.subarray(sourceOffset, sourceOffset + rowSize),
              row * rowSize,
            );
          }
          if (destinationDisplayP3) {
            convertSrgbToDisplayP3(
              staged,
              premultiplied === true,
              destination.premultipliedAlpha === true,
            );
          } else if (needsConversion) {
            convertAlpha(
              staged,
              premultiplied === true,
              destination.premultipliedAlpha === true,
            );
          }
          bytes = staged;
        }
        device.queue.writeTexture(
          destination,
          bytes,
          { bytesPerRow: rowSize },
          copySize,
        );
      },
    });
  }

  async dispose() {
    this.device?.destroy();
    // Drop the reference to the dawn.node instance so node can exit.
    this.device = null;
    this.gpu = null;
  }
}

interface BitmapData {
  data: number[];
  width: number;
  height: number;
  format: string;
}

export const encodeImage = (bitmap: BitmapData) => {
  const { width, height, format } = bitmap;
  let data = new Uint8Array(bitmap.data);
  // Convert BGRA to RGBA if necessary
  if (format === "bgra8unorm") {
    data = new Uint8Array(bitmap.data.length);
    for (let i = 0; i < bitmap.data.length; i += 4) {
      data[i] = bitmap.data[i + 2]; // R
      data[i + 1] = bitmap.data[i + 1]; // G
      data[i + 2] = bitmap.data[i]; // B
      data[i + 3] = bitmap.data[i + 3]; // A
    }
  } else if (format !== "rgba8unorm") {
    throw new Error(`Unsupported format ${format}`);
  }
  // Create a new PNG
  const png = new PNG({
    width: width,
    height: height,
    filterType: -1,
  });
  png.data = Buffer.from(data);
  return png;
};

interface CheckImageOptions {
  maxPixelDiff?: number;
  threshold?: number;
  overwrite?: boolean;
  mute?: boolean;
  shouldFail?: boolean;
}

// On Github Action, the image decoding is slightly different
// all tests that show the oslo.jpg have small differences but look ok
const defaultCheckImageOptions = {
  maxPixelDiff: 200,
  threshold: 0.1,
  overwrite: false,
  mute: false,
  shouldFail: false,
};

export const checkImage = (
  toTest: PNG,
  relPath: string,
  opts?: CheckImageOptions,
) => {
  const options = { ...defaultCheckImageOptions, ...opts };
  const { overwrite, threshold, mute, maxPixelDiff, shouldFail } = options;
  const p = path.resolve(__dirname, relPath);
  if (fs.existsSync(p) && !overwrite) {
    const ref = fs.readFileSync(p);
    const baseline = PNG.sync.read(ref);
    const diffImage = new PNG({
      width: baseline.width,
      height: baseline.height,
    });
    if (baseline.width !== toTest.width || baseline.height !== toTest.height) {
      throw new Error(
        `Image sizes don't match: ${baseline.width}x${baseline.height} vs ${toTest.width}x${toTest.height}`,
      );
    }
    const diffPixelsCount = pixelmatch(
      baseline.data,
      toTest.data,
      diffImage.data,
      baseline.width,
      baseline.height,
      { threshold },
    );
    if (!mute) {
      if (diffPixelsCount > maxPixelDiff && !shouldFail) {
        console.log(`${p} didn't match`);
        fs.writeFileSync(`${p}.test.png`, PNG.sync.write(toTest));
        fs.writeFileSync(`${p}-diff-test.png`, PNG.sync.write(diffImage));
      }
      if (shouldFail) {
        expect(diffPixelsCount).not.toBeLessThanOrEqual(maxPixelDiff);
      } else {
        expect(diffPixelsCount).toBeLessThanOrEqual(maxPixelDiff);
      }
    }
    return diffPixelsCount;
  } else {
    const buffer = PNG.sync.write(toTest);
    fs.writeFileSync(p, buffer);
  }
  return 0;
};

export const itSkipsOnWeb = (name: string, fn: () => Promise<void>) => {
  it(name, async () => {
    if (client.OS === "web") {
      return;
    }
    await fn();
  });
};

// URL a test can `fetch(...).then(r => r.blob())` on the device to get one of
// the fixtures in ./assets.
//
// React Native's Android networking stack (OkHttp) has no handler for the data:
// scheme, so an inline `data:image/png;base64,...` URL rejects there with
// "Network request failed" (iOS works, since NSURLSession decodes data: URLs
// itself). Device clients therefore load fixtures over HTTP from the test
// server started in globalSetup. Chrome and node both support data: URLs and
// keep the inline form, which leaves the reference clients independent of that
// server.
export const fixtureUrl = (fileName: string): string => {
  if (client.OS === "ios" || client.OS === "android") {
    return `http://${global.testHost}:${TEST_SERVER_PORT}/${fileName}`;
  }
  const p = path.resolve(__dirname, "assets", fileName);
  return `data:image/png;base64,${fs.readFileSync(p).toString("base64")}`;
};

export const decodeImage = (relPath: string): BitmapData => {
  const p = path.resolve(__dirname, relPath);
  const data = fs.readFileSync(p);
  const png = PNG.sync.read(data);

  const bitmap: BitmapData = {
    data: Array.from(png.data),
    width: png.width,
    height: png.height,
    format: "rgba8unorm",
  };

  return bitmap;
};
