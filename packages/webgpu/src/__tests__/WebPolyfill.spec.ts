// The web polyfill for the RNWebGPU native module runs against the DOM, so it
// is exercised here with a minimal stand-in for `window` and `document`.

import type { CanvasStats } from "../types";

interface FakeCanvas {
  context: object | null;
  width: number;
  height: number;
  attributes: Record<string, string>;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  getContext(contextId: string): object | null;
}

const makeCanvas = (context: object | null): FakeCanvas => ({
  context,
  width: 0,
  height: 0,
  attributes: {},
  getAttribute(name) {
    return this.attributes[name] ?? null;
  },
  setAttribute(name, value) {
    this.attributes[name] = value;
    if (name === "width" || name === "height") {
      this[name] = Number(value);
    }
  },
  getContext() {
    return this.context;
  },
});

type Polyfill = {
  getCanvasStats: (contextId: number) => CanvasStats;
  MakeWebGPUCanvasContext: (
    contextId: number,
    width: number,
    height: number,
  ) => (object & { present: () => void }) | null;
};

const loadPolyfill = (canvas: FakeCanvas): Polyfill => {
  const g = globalThis as Record<string, unknown>;
  g.window = { devicePixelRatio: 2 };
  g.document = { getElementById: () => canvas };
  jest.isolateModules(() => {
    require("../WebPolyfillGPUModule");
  });
  return (g.window as { RNWebGPU: Polyfill }).RNWebGPU;
};

describe("Web polyfill", () => {
  afterEach(() => {
    const g = globalThis as Record<string, unknown>;
    delete g.window;
    delete g.document;
  });

  it("returns the canvas context with a no-op present()", () => {
    const context = {};
    const canvas = makeCanvas(context);
    const RNWebGPU = loadPolyfill(canvas);
    const result = RNWebGPU.MakeWebGPUCanvasContext(1, 100, 50);
    expect(result).toBe(context);
    expect(typeof result!.present).toBe("function");
    expect(canvas.attributes).toEqual({ width: "200", height: "100" });
    // Browsers without GPUCanvasContext.getConfiguration().
    expect(RNWebGPU.getCanvasStats(1).surface).toBeNull();
  });

  it("returns null when the browser has no WebGPU context", () => {
    // canvas.getContext("webgpu") returns null when WebGPU is unavailable
    // (e.g. Safari with the WebGPU feature flag turned off).
    const RNWebGPU = loadPolyfill(makeCanvas(null));
    expect(RNWebGPU.MakeWebGPUCanvasContext(1, 100, 50)).toBeNull();
    expect(RNWebGPU.getCanvasStats(1).surface).toBeNull();
  });

  it("reads the live drawing buffer without claiming or resizing the canvas", () => {
    let format: GPUTextureFormat | null = null;
    const canvas = makeCanvas({
      getConfiguration: () => (format ? { format } : null),
    });
    const getContext = jest.spyOn(canvas, "getContext");
    const api = loadPolyfill(canvas);
    expect(api.getCanvasStats(1).surface).toBeNull();
    expect(getContext).not.toHaveBeenCalled();
    const ctx = api.MakeWebGPUCanvasContext(1, 100, 50)!;
    expect(api.getCanvasStats(1).surface).toBeNull();
    format = "bgra8unorm";
    ctx.present();
    const first = api.getCanvasStats(1);
    expect(first.frames).toBeNull();
    expect(first.surface).toEqual({
      pixelWidth: 200,
      pixelHeight: 100,
      format,
      bytesPerBuffer: 80000,
      attached: true,
    });
    canvas.width = 300;
    format = "rgba16float";
    const next = api.getCanvasStats(1);
    expect(next.timestamp).toBeGreaterThanOrEqual(first.timestamp);
    expect(next.surface?.bytesPerBuffer).toBe(240000);
    expect(first.surface?.pixelWidth).toBe(200);
    format = null;
    expect(api.getCanvasStats(1).surface).toBeNull();
    expect(getContext).toHaveBeenCalledTimes(1);
  });
});
