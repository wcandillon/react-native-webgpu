import type { NativeBufferWebSource } from "./types";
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
  // On web there is no manual present; expose a no-op so RNCanvasContext's
  // present() (called after queue.submit() on native) is callable here too.
  return Object.assign(context, { present: () => {} });
}

let nextContextId = 1;
let nextNativeBufferViewId = 1;

// The web counterpart of NativeBufferViewRegistry::present. There is no
// native buffer on the web: `frame` is an ImageBitmap or a canvas, and the
// view keeps a copy of its pixels, so the source can be closed, presented to
// other views or drawn again right after the call. The fences are not needed:
// the browser orders the copy after the GPU work that wrote the source.
function presentNativeBuffer(viewId: number, frame: unknown) {
  const source = frame as NativeBufferWebSource | null;
  if (
    source === null ||
    typeof source !== "object" ||
    !(source.width > 0) ||
    !(source.height > 0)
  ) {
    throw new Error(
      "presentNativeBuffer: on the web, the frame is an ImageBitmap, an " +
        "OffscreenCanvas or a canvas, with a size",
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
  if (canvas.width !== source.width || canvas.height !== source.height) {
    canvas.width = source.width;
    canvas.height = source.height;
  }
  const context = canvas.getContext("2d");
  if (!context) {
    return;
  }
  // Replace the pixels, alpha included, rather than blend over the last ones.
  context.globalCompositeOperation = "copy";
  context.drawImage(source, 0, 0);
  layoutNativeBufferViewCanvas(canvas);
}

// @ts-expect-error - polyfill for RNWebGPU native module
window.RNWebGPU = {
  allocateContextId: () => nextContextId++,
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
