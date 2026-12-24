// Only used on the web
export function contextIdToId(contextId: number) {
  return "rnwgpu-canvas-" + contextId;
}

// Only used on the web
export function nativeBufferViewIdToId(viewId: number) {
  return "rnwgpu-native-buffer-view-" + viewId;
}

// Only used on the web: fits the canvas of a NativeBufferView in its
// container according to its resize mode (data-resize-mode). The drawing
// buffer of the canvas is the presented buffer, in physical pixels.
export function layoutNativeBufferViewCanvas(canvas: HTMLCanvasElement) {
  const mode = canvas.dataset.resizeMode;
  const { style } = canvas;
  if (mode === "topLeft") {
    // Not scaled: one pixel of the buffer on one pixel of the display. The
    // container crops what overflows.
    const dpr = window.devicePixelRatio || 1;
    style.width = `${canvas.width / dpr}px`;
    style.height = `${canvas.height / dpr}px`;
    style.objectFit = "fill";
    return;
  }
  style.width = "100%";
  style.height = "100%";
  style.objectFit = mode === "contain" || mode === "cover" ? mode : "fill";
}
