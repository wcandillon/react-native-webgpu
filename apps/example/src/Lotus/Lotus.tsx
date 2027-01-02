import React from "react";
import { StyleSheet, View } from "react-native";
import { Canvas } from "react-native-webgpu";

import { useWebGPU } from "../components/useWebGPU";

import { program } from "./scene";

/** The flowers of https://wcandillon.dev/articles/webgpu-for-two-computers. */
export function Lotus() {
  const ref = useWebGPU(async ({ context, device, presentationFormat }) => {
    const { width, height } = context.canvas;
    const scene = await program({
      device,
      format: presentationFormat,
      label: "lotus",
    });
    const start = Date.now();
    return (timestamp) => {
      const encoder = device.createCommandEncoder();
      scene.draw(encoder, context.getCurrentTexture().createView(), {
        width,
        height,
        scale: height / 1080,
        time: (timestamp - start) / 1000,
      });
      device.queue.submit([encoder.finish()]);
    };
  });
  return (
    <View style={style.container}>
      <Canvas ref={ref} style={style.webgpu} />
    </View>
  );
}

const style = StyleSheet.create({
  container: {
    flex: 1,
  },
  webgpu: {
    flex: 1,
  },
});
