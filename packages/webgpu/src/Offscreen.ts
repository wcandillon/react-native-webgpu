// Draws the canvas texture as is into a target of the same size.
const blitShader = /* wgsl */ `
@group(0) @binding(0) var source: texture_2d<f32>;

@vertex
fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let uv = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return vec4f(uv * 2.0 - 1.0, 0.0, 1.0);
}

@fragment
fn fs(@builtin(position) position: vec4f) -> @location(0) vec4f {
  return textureLoad(source, vec2u(position.xy), 0);
}
`;

interface OffscreenImageData {
  /** RGBA, 8 bits per channel, row by row from the top, without padding. */
  data: number[];
  width: number;
  height: number;
  /** @deprecated The pixels are always RGBA, whatever the canvas format. */
  format: GPUTextureFormat;
}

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

  getImageData(): Promise<OffscreenImageData> {
    const device = this.context.getDevice();
    const texture = this.context.getTexture();
    const { width, height } = texture;
    const rowSize = width * 4;
    // WebGPU copies rows in multiples of 256 bytes.
    const bytesPerRow = Math.ceil(rowSize / 256) * 256;

    device.pushErrorScope("validation");
    // Let the GPU convert the canvas format to RGBA. Reading an sRGB format
    // decodes it, so the target has to encode it again.
    const format = texture.format.endsWith("-srgb")
      ? "rgba8unorm-srgb"
      : "rgba8unorm";
    const target = device.createTexture({
      size: [width, height],
      format,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    const buffer = device.createBuffer({
      size: bytesPerRow * height,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    const module = device.createShaderModule({ code: blitShader });
    const pipeline = device.createRenderPipeline({
      layout: "auto",
      vertex: { module, entryPoint: "vs" },
      fragment: { module, entryPoint: "fs", targets: [{ format }] },
    });
    const bindGroup = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: texture.createView() }],
    });
    const commandEncoder = device.createCommandEncoder();
    const pass = commandEncoder.beginRenderPass({
      colorAttachments: [
        { view: target.createView(), loadOp: "clear", storeOp: "store" },
      ],
    });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bindGroup);
    pass.draw(3);
    pass.end();
    commandEncoder.copyTextureToBuffer(
      { texture: target },
      { buffer, bytesPerRow },
      [width, height],
    );
    device.queue.submit([commandEncoder.finish()]);

    return Promise.all([
      device.popErrorScope(),
      buffer.mapAsync(GPUMapMode.READ),
    ])
      .then(([error]) => {
        if (error) {
          throw new Error(`getImageData() failed: ${error.message}`);
        }
        const padded = new Uint8Array(buffer.getMappedRange());
        const pixels = new Uint8Array(rowSize * height);
        for (let y = 0; y < height; y++) {
          const start = y * bytesPerRow;
          pixels.set(padded.subarray(start, start + rowSize), y * rowSize);
        }
        return {
          data: Array.from(pixels),
          width,
          height,
          format: "rgba8unorm" as const,
        };
      })
      .finally(() => {
        buffer.destroy();
        target.destroy();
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
