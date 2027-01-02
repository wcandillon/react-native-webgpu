// Bytes per pixel of the formats getImageData() can read back.
const bytesPerPixel: Partial<Record<GPUTextureFormat, number>> = {
  rgba8unorm: 4,
  "rgba8unorm-srgb": 4,
  bgra8unorm: 4,
  "bgra8unorm-srgb": 4,
  rgb10a2unorm: 4,
  rgba16float: 8,
};

export class GPUOffscreenCanvas {
  width: number;
  height: number;

  private context: GPUOffscreenCanvasContext;

  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
    this.context = new GPUOffscreenCanvasContext(this);
  }

  getContext(contextId: "webgpu"): GPUOffscreenCanvasContext | null {
    if (contextId === "webgpu") {
      return this.context;
    }
    // Implement other context types if necessary
    return null;
  }

  getImageData() {
    const device = this.context.getDevice();
    const texture = this.context.getTexture();
    const pixelSize = bytesPerPixel[texture.format];
    if (pixelSize === undefined) {
      throw new Error(
        `getImageData() does not support the ${texture.format} format`,
      );
    }
    const commandEncoder = device.createCommandEncoder();
    const bytesPerRow = this.width * pixelSize;
    const buffer = device.createBuffer({
      size: bytesPerRow * this.height,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    commandEncoder.copyTextureToBuffer(
      { texture: texture },
      { buffer: buffer, bytesPerRow },
      [this.width, this.height],
    );
    device.queue.submit([commandEncoder.finish()]);

    return buffer.mapAsync(GPUMapMode.READ).then(() => {
      const arrayBuffer = buffer.getMappedRange();
      const uint8Array = new Uint8Array(arrayBuffer);
      const data = Array.from(uint8Array);
      buffer.unmap();
      return {
        data,
        width: this.width,
        height: this.height,
        format: texture.format,
      };
    });
  }
}

class GPUOffscreenCanvasContext implements GPUCanvasContext {
  __brand = "GPUCanvasContext" as const;

  private texture: GPUTexture | null = null;
  private device: GPUDevice | null = null;
  private configuration: GPUCanvasConfigurationOut | null = null;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  constructor(public readonly canvas: any) {}
  getConfiguration(): GPUCanvasConfigurationOut | null {
    return this.configuration && { ...this.configuration };
  }

  present() {
    // Offscreen contexts have nothing to present; readback is via getImageData.
  }

  getDevice() {
    if (!this.device) {
      throw new Error("Device is not configured.");
    }
    return this.device;
  }

  getTexture() {
    if (!this.texture) {
      throw new Error("Texture is not configured");
    }
    return this.texture;
  }

  configure(config: GPUCanvasConfiguration) {
    // Recreate the drawing buffer from the configuration, like a web canvas.
    // COPY_SRC and TEXTURE_BINDING stay on so getImageData() and sampling of
    // getCurrentTexture() keep working even when the caller only asks for the
    // default RENDER_ATTACHMENT usage.
    if (this.texture) {
      this.texture.destroy();
    }
    this.device = config.device;
    this.texture = config.device.createTexture({
      size: [this.canvas.width, this.canvas.height],
      format: config.format,
      usage:
        GPUTextureUsage.RENDER_ATTACHMENT |
        GPUTextureUsage.COPY_SRC |
        GPUTextureUsage.TEXTURE_BINDING |
        (config.usage ?? 0),
      viewFormats: Array.from(config.viewFormats ?? []),
    });
    this.configuration = {
      device: config.device,
      format: config.format,
      usage: config.usage ?? GPUTextureUsage.RENDER_ATTACHMENT,
      viewFormats: Array.from(config.viewFormats ?? []),
      colorSpace: config.colorSpace ?? "srgb",
      alphaMode: config.alphaMode ?? "opaque",
    };
    return undefined;
  }

  unconfigure() {
    // Unconfigure the canvas context
    if (this.texture) {
      this.texture.destroy();
    }
    this.texture = null;
    this.device = null;
    this.configuration = null;
    return undefined;
  }

  getCurrentTexture(): GPUTexture {
    if (!this.texture) {
      throw new Error("Texture is not configured");
    }
    return this.texture;
  }
}
