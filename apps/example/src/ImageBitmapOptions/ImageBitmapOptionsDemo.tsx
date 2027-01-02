import React, { useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useDevice } from "react-native-webgpu";

import { Texture } from "../components/Texture";
import { fetchAsset } from "../components/useAssets";

type Mode = "full" | "crop" | "resize" | "flip";

const MODES: { id: Mode; label: string }[] = [
  { id: "full", label: "Full" },
  { id: "crop", label: "Crop" },
  { id: "resize", label: "Resize" },
  { id: "flip", label: "Flip" },
];

const decodeForMode = async (mode: Mode) => {
  const response = await fetchAsset(require("../assets/Di-3d.png"));
  const blob = await response.blob();
  if (mode === "crop") {
    // Keep a square from the middle of the asset so the crop is obvious.
    return createImageBitmap(blob, 40, 40, 120, 120);
  }
  if (mode === "resize") {
    return createImageBitmap(blob, { resizeWidth: 64, resizeHeight: 64 });
  }
  if (mode === "flip") {
    return createImageBitmap(blob, { imageOrientation: "flipY" });
  }
  return createImageBitmap(blob);
};

export const ImageBitmapOptionsDemo = () => {
  const { device } = useDevice();
  const [mode, setMode] = useState<Mode>("full");
  const [texture, setTexture] = useState<GPUTexture | null>(null);
  const [sizeLabel, setSizeLabel] = useState("");

  useEffect(() => {
    if (!device) {
      return;
    }

    let cancelled = false;
    let currentTexture: GPUTexture | null = null;
    let bitmap: ImageBitmap | null = null;

    (async () => {
      bitmap = await decodeForMode(mode);
      if (cancelled) {
        bitmap.close();
        return;
      }

      currentTexture = device.createTexture({
        size: [bitmap.width, bitmap.height],
        format: "rgba8unorm",
        usage:
          GPUTextureUsage.TEXTURE_BINDING |
          GPUTextureUsage.COPY_DST |
          GPUTextureUsage.RENDER_ATTACHMENT,
      });
      device.queue.copyExternalImageToTexture(
        { source: bitmap },
        { texture: currentTexture },
        [bitmap.width, bitmap.height],
      );
      setTexture(currentTexture);
      setSizeLabel(`${bitmap.width} × ${bitmap.height}`);
      bitmap.close();
    })();

    return () => {
      cancelled = true;
      currentTexture?.destroy();
      setTexture(null);
    };
  }, [device, mode]);

  return (
    <View style={styles.container}>
      <Texture device={device} texture={texture} style={styles.canvas} />
      <View style={styles.controls}>
        {MODES.map((item) => (
          <Pressable
            key={item.id}
            accessibilityRole="button"
            style={[styles.button, mode === item.id && styles.buttonActive]}
            onPress={() => setMode(item.id)}
          >
            <Text style={styles.buttonLabel}>{item.label}</Text>
          </Pressable>
        ))}
      </View>
      {sizeLabel ? <Text style={styles.size}>{sizeLabel}</Text> : null}
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "black",
    alignItems: "center",
    justifyContent: "center",
  },
  canvas: {
    width: 280,
    height: 280,
  },
  controls: {
    position: "absolute",
    top: 24,
    left: 16,
    flexDirection: "row",
    gap: 8,
  },
  button: {
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 8,
    backgroundColor: "rgba(0,0,0,0.65)",
  },
  buttonActive: {
    backgroundColor: "rgba(255,255,255,0.22)",
  },
  buttonLabel: {
    color: "white",
    fontSize: 14,
    fontWeight: "600",
  },
  size: {
    position: "absolute",
    bottom: 32,
    color: "white",
    fontSize: 16,
  },
});
