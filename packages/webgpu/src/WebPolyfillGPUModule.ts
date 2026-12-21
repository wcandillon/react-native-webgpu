import type { CanvasStats } from "./types";
import {
  contextIdToId,
  layoutNativeBufferViewCanvas,
  nativeBufferViewIdToId,
} from "./utils";

const fabric = true;

function getNativeSurface(contextId: number) {
  const canvas = document.getElementById(
    contextIdToId(contextId),
  ) as HTMLCanvasElement;

  // Layout size, like the native view size in dp: unlike
  // getBoundingClientRect() it ignores CSS transforms.
  const { clientHeight: height, clientWidth: width } = canvas;

  return {
    surface: BigInt(contextId),
    height,
    width,
    clientHeight: height,
    clientWidth: width,
    // On web the real DOM canvas handles events; delegate to it.
    addEventListener: canvas.addEventListener.bind(canvas),
    removeEventListener: canvas.removeEventListener.bind(canvas),
    dispatchEvent: canvas.dispatchEvent.bind(canvas),
    setPointerCapture: canvas.setPointerCapture.bind(canvas),
    releasePointerCapture: canvas.releasePointerCapture.bind(canvas),
  };
}

// A stats read must never claim a canvas with getContext() or resize it.
const contexts = new WeakMap<HTMLCanvasElement, GPUCanvasContext>();

function getCanvasStats(contextId: number): CanvasStats {
  const canvas = document.getElementById(
    contextIdToId(contextId),
  ) as HTMLCanvasElement | null;
  const config = canvas && contexts.get(canvas)?.getConfiguration?.();
  const timestamp = performance.now();
  if (!canvas || !config) {
    return { timestamp, frames: null, surface: null };
  }
  const { width, height } = canvas;
  return {
    timestamp,
    frames: null,
    surface: {
      pixelWidth: width,
      pixelHeight: height,
      format: config.format,
      bytesPerBuffer:
        width * height * (config.format === "rgba16float" ? 8 : 4),
      attached: true,
    },
  };
}

function makeWebGPUCanvasContext(
  contextId: number,
  width: number,
  height: number,
) {
  const canvas = document.getElementById(
    contextIdToId(contextId),
  ) as HTMLCanvasElement;

  const dpr = window.devicePixelRatio || 1;
  const pixelWidth = (width * dpr).toString();
  const pixelHeight = (height * dpr).toString();

  if (
    canvas.getAttribute("width") !== pixelWidth ||
    canvas.getAttribute("height") !== pixelHeight
  ) {
    canvas.setAttribute("width", pixelWidth);
    canvas.setAttribute("height", pixelHeight);
  }

  const context = canvas.getContext("webgpu");
  // null when the browser has no WebGPU support (e.g. Safari with the WebGPU
  // flag off).
  if (!context) {
    return null;
  }
  contexts.set(canvas, context);
  // On web there is no manual present; expose a no-op so RNCanvasContext's
  // present() (called after queue.submit() on native) is callable here too.
  return Object.assign(context, { present: () => {} });
}

let nextContextId = 1;
let nextNativeBufferViewId = 1;

// The size of a canvas image source in pixels, as drawImage() sees it.
function sizeOfImageSource(source: CanvasImageSource) {
  if ("displayWidth" in source) {
    // A VideoFrame
    return { width: source.displayWidth, height: source.displayHeight };
  }
  if (source instanceof HTMLVideoElement) {
    return { width: source.videoWidth, height: source.videoHeight };
  }
  if (source instanceof HTMLImageElement) {
    return { width: source.naturalWidth, height: source.naturalHeight };
  }
  if (source instanceof SVGImageElement) {
    return {
      width: source.width.baseVal.value,
      height: source.height.baseVal.value,
    };
  }
  return { width: source.width, height: source.height };
}

// The web counterpart of NativeBufferViewRegistry::present. On the web, the
// native buffer is a canvas image source, as in drawImage(): an ImageBitmap,
// an OffscreenCanvas, a canvas, a VideoFrame, or an image or video element.
// The view keeps a copy of its pixels, so the source can be closed, presented
// to other views or drawn again right after the call. The fences are not
// needed: the browser orders the copy after the GPU work that wrote the
// source.
function presentNativeBuffer(viewId: number, frame: unknown) {
  const source = frame as CanvasImageSource | null;
  const { width, height } =
    source !== null && typeof source === "object"
      ? sizeOfImageSource(source)
      : { width: 0, height: 0 };
  if (source === null || !(width > 0) || !(height > 0)) {
    throw new Error(
      "presentNativeBuffer: on the web, the frame is a canvas image source " +
        "(an ImageBitmap, a canvas, a VideoFrame, an image or a video) that " +
        "has a size",
    );
  }
  const canvas = document.getElementById(
    nativeBufferViewIdToId(viewId),
  ) as HTMLCanvasElement | null;
  if (!canvas) {
    // The view is gone: dropped, as on native.
    return;
  }
  // Setting the size clears the canvas, even to the same value.
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  const context = canvas.getContext("2d");
  if (!context) {
    return;
  }
  // Replace the pixels, alpha included, rather than blend over the last ones.
  context.globalCompositeOperation = "copy";
  context.drawImage(source, 0, 0, width, height);
  layoutNativeBufferViewCanvas(canvas);
}

// @ts-expect-error - polyfill for RNWebGPU native module
window.RNWebGPU = {
  allocateContextId: () => nextContextId++,
  getCanvasStats,
  getNativeSurface,
  // Unlike native, this can return null; Canvas.getContext() is typed
  // `RNCanvasContext | null` and passes it through.
  MakeWebGPUCanvasContext:
    makeWebGPUCanvasContext as typeof RNWebGPU.MakeWebGPUCanvasContext,
  // On web the browser owns the canvas/context lifecycle; nothing to retire.
  destroyContext: (_contextId: number) => {},
  // NativeBufferView: the canvas of the view is the registry entry, and the
  // DOM owns it.
  allocateNativeBufferViewId: () => nextNativeBufferViewId++,
  retainNativeBufferView: (_viewId: number) => {},
  releaseNativeBufferView: (_viewId: number) => {},
  presentNativeBuffer,
  fabric,
};
