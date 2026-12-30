import {
  NavigationContext,
  NavigationRouteContext,
} from "@react-navigation/native";
import { observeCanvas } from "@retine/react-native";
import React, {
  useContext,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
} from "react";
import type { CanvasProps, CanvasRef, CanvasStats } from "react-native-webgpu";
import { Canvas as WebGPUCanvas } from "react-native-webgpu";

import { isTesting } from "./navigation";
import { retine } from "./retine";

const INTERVAL = 1000;

/**
 * Samples the time between two frames, averaged over each second. The first
 * and the last second of an animation are only partly animated: a second
 * counts when the canvas also presented in the one before and the one after.
 */
const sampleFrames = (read: () => CanvasStats | undefined, label: string) => {
  let last = read();
  let previous = 0;
  let candidate: number | null = null;
  const timer = setInterval(() => {
    const stats = read();
    if (!stats?.frames) {
      return;
    }
    const presented = last?.frames
      ? stats.frames.presented - last.frames.presented
      : 0;
    const elapsed = last ? stats.timestamp - last.timestamp : 0;
    if (presented > 0 && candidate !== null) {
      retine?.recordTiming("frameMs", candidate, { label });
    }
    candidate = presented > 0 && previous > 0 ? elapsed / presented : null;
    previous = presented;
    last = stats;
  }, INTERVAL);
  return () => clearInterval(timer);
};

/** The name of the screen: "Cube", or "ThreeJS.Cube" for a nested one. */
const useScreenName = () => {
  const name = useContext(NavigationRouteContext)?.name ?? "unknown";
  const parent = useContext(NavigationContext)?.getParent()?.getState();
  return parent ? `${parent.routes[parent.index].name}.${name}` : name;
};

const ObservedCanvas = ({ ref, ...props }: CanvasProps) => {
  const canvas = useRef<CanvasRef>(null);
  const label = useRef(useScreenName()).current;
  useImperativeHandle(ref, () => canvas.current!, []);
  useLayoutEffect(() => {
    if (!retine || isTesting()) {
      return undefined;
    }
    const stopObserving = observeCanvas(retine, canvas, { label });
    const stopSampling = sampleFrames(() => canvas.current?.getStats(), label);
    return () => {
      stopSampling();
      stopObserving();
    };
  }, [label]);
  return <WebGPUCanvas ref={canvas} {...props} />;
};

/** The Canvas of React Native WebGPU, reported under the name of its screen. */
export const Canvas = retine ? ObservedCanvas : WebGPUCanvas;
