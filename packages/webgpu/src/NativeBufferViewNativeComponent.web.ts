import React, { useEffect, useLayoutEffect, useRef } from "react";
import { StyleSheet, View } from "react-native";
import type { CodegenTypes, HostInstance, ViewProps } from "react-native";

import { layoutNativeBufferViewCanvas, nativeBufferViewIdToId } from "./utils";

type PixelSizeChangeEvent = Readonly<{
  width: CodegenTypes.Int32;
  height: CodegenTypes.Int32;
}>;

export interface NativeProps extends ViewProps {
  viewId: CodegenTypes.Int32;
  resizeMode?: CodegenTypes.WithDefault<
    "stretch" | "contain" | "cover" | "topLeft",
    "stretch"
  >;
  onPixelSizeChange?: CodegenTypes.DirectEventHandler<PixelSizeChangeEvent>;
}

// The size of `entry` in physical pixels. devicePixelContentBoxSize is the
// size the browser snapped to the pixel grid; without it (Safari), the CSS
// size times the pixel ratio is the closest there is.
const pixelSizeOf = (entry: ResizeObserverEntry) => {
  const box = entry.devicePixelContentBoxSize?.[0];
  if (box) {
    return { width: box.inlineSize, height: box.blockSize };
  }
  const dpr = window.devicePixelRatio || 1;
  return {
    width: Math.round(entry.contentRect.width * dpr),
    height: Math.round(entry.contentRect.height * dpr),
  };
};

// The web counterpart of the native view: a container that takes the props of
// a View, and a canvas that holds a copy of the last buffer presented
// (RNWebGPU.presentNativeBuffer in WebPolyfillGPUModule.ts draws into it).
// eslint-disable-next-line import/no-default-export
export default function NativeBufferViewNativeComponent(
  props: NativeProps,
): React.JSX.Element {
  const { viewId, resizeMode, onPixelSizeChange, style, ...rest } = props;
  const container = useRef<HostInstance>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const onPixelSizeChangeRef = useRef(onPixelSizeChange);
  onPixelSizeChangeRef.current = onPixelSizeChange;

  // A layout effect, so the mode is in place before the first present.
  useLayoutEffect(() => {
    if (canvas.current) {
      canvas.current.dataset.resizeMode = resizeMode ?? "stretch";
      layoutNativeBufferViewCanvas(canvas.current);
    }
  }, [resizeMode]);

  useEffect(() => {
    // On react-native-web, the ref of a View is its DOM element.
    const element = container.current as unknown as Element | null;
    if (!element || typeof ResizeObserver === "undefined") {
      return;
    }
    let width = 0;
    let height = 0;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1];
      if (!entry) {
        return;
      }
      // A change of pixel ratio changes what "not scaled" means.
      if (canvas.current) {
        layoutNativeBufferViewCanvas(canvas.current);
      }
      const size = pixelSizeOf(entry);
      if (
        size.width <= 0 ||
        size.height <= 0 ||
        (size.width === width && size.height === height)
      ) {
        return;
      }
      ({ width, height } = size);
      onPixelSizeChangeRef.current?.({
        nativeEvent: size,
      } as Parameters<NonNullable<NativeProps["onPixelSizeChange"]>>[0]);
    });
    try {
      observer.observe(element, { box: "device-pixel-content-box" });
    } catch {
      // No device-pixel-content-box (Safari).
      observer.observe(element);
    }
    return () => observer.disconnect();
  }, []);

  return React.createElement(
    View,
    { ...rest, ref: container, style: [style, styles.container] },
    React.createElement("canvas", {
      ref: canvas,
      id: nativeBufferViewIdToId(viewId),
      style: canvasStyle,
    }),
  );
}

const canvasStyle = {
  position: "absolute",
  left: 0,
  top: 0,
  // The container handles the events, like the native view.
  pointerEvents: "none",
} as const;

const styles = StyleSheet.create({
  container: {
    overflow: "hidden",
  },
});
