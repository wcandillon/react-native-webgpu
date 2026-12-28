import { checkImage, client, encodeImage } from "./setup";

describe("Texture", () => {
  it("Check usage", async () => {
    const result = await client.eval(() => {
      return (
        GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING
      );
    });
    expect(result).toBe(20);
  });
  it("create texture (1)", async () => {
    const result = await client.eval(({ device }) => {
      const textureSize = 512;
      const texture = device.createTexture({
        size: [textureSize, textureSize],
        format: "rgba8unorm",
        usage:
          GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
        label: "texture",
      });
      return [
        texture.label,
        texture.width,
        texture.height,
        texture.depthOrArrayLayers,
        texture.mipLevelCount,
        texture.sampleCount,
        texture.dimension,
        texture.format,
        texture.usage,
      ];
    });
    expect(result).toEqual([
      "texture",
      512,
      512,
      1,
      1,
      1,
      "2d",
      "rgba8unorm",
      20,
    ]);
  });
  it("Write to texture", async () => {
    const result = await client.eval(
      ({ device, shaders: { triangleVertWGSL, redFragWGSL } }) => {
        // Define the size of the off-screen texture
        const textureWidth = 800;
        const textureHeight = 600;

        // Calculate bytesPerRow to be a multiple of 256
        const bytesPerRow = Math.ceil((textureWidth * 4) / 256) * 256;

        // Calculate the required buffer size
        const bufferSize = bytesPerRow * textureHeight;

        // Create the off-screen texture
        const texture = device.createTexture({
          size: [textureWidth, textureHeight],
          format: "rgba8unorm",
          usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
        });

        const pipeline = device.createRenderPipeline({
          layout: "auto",
          vertex: {
            module: device.createShaderModule({
              code: triangleVertWGSL,
            }),
            entryPoint: "main",
          },
          fragment: {
            module: device.createShaderModule({
              code: redFragWGSL,
            }),
            entryPoint: "main",
            targets: [
              {
                format: "rgba8unorm",
              },
            ],
          },
          primitive: {
            topology: "triangle-list",
          },
        });

        // Create a buffer to store the rendered image
        const outputBuffer = device.createBuffer({
          size: bufferSize,
          usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
        });

        const commandEncoder = device.createCommandEncoder();
        const textureView = texture.createView();

        const renderPassDescriptor: GPURenderPassDescriptor = {
          colorAttachments: [
            {
              view: textureView,
              clearValue: [0, 0, 0, 1],
              loadOp: "clear",
              storeOp: "store",
            },
          ],
        };

        const passEncoder =
          commandEncoder.beginRenderPass(renderPassDescriptor);
        passEncoder.setPipeline(pipeline);
        passEncoder.draw(3);
        passEncoder.end();

        // Copy the rendered texture to the output buffer
        commandEncoder.copyTextureToBuffer(
          { texture },
          { buffer: outputBuffer, bytesPerRow: bytesPerRow },
          [textureWidth, textureHeight],
        );

        device.queue.submit([commandEncoder.finish()]);
        return [
          texture.label,
          texture.width,
          texture.height,
          texture.depthOrArrayLayers,
          texture.mipLevelCount,
          texture.sampleCount,
          texture.dimension,
          texture.format,
          texture.usage,
        ];
      },
    );
    expect(result).toEqual(["", 800, 600, 1, 1, 1, "2d", "rgba8unorm", 17]);
  });
  it("Create texture and reads it", async () => {
    const result = await client.eval(
      ({
        device,
        shaders: { triangleVertWGSL, redFragWGSL },
        gpu,
        ctx,
        canvas,
      }) => {
        const pipeline = device.createRenderPipeline({
          layout: "auto",
          vertex: {
            module: device.createShaderModule({
              code: triangleVertWGSL,
            }),
          },
          fragment: {
            module: device.createShaderModule({
              code: redFragWGSL,
            }),
            targets: [
              {
                format: gpu.getPreferredCanvasFormat(),
              },
            ],
          },
          primitive: {
            topology: "triangle-list",
          },
        });

        const commandEncoder = device.createCommandEncoder();
        const textureView = ctx.getCurrentTexture().createView();

        const renderPassDescriptor: GPURenderPassDescriptor = {
          colorAttachments: [
            {
              view: textureView,
              clearValue: [0, 0, 0, 0],
              loadOp: "clear",
              storeOp: "store",
            },
          ],
        };

        const passEncoder =
          commandEncoder.beginRenderPass(renderPassDescriptor);
        passEncoder.setPipeline(pipeline);
        passEncoder.draw(3);
        passEncoder.end();

        device.queue.submit([commandEncoder.finish()]);
        return canvas.getImageData();
      },
    );
    const image = encodeImage(result);
    checkImage(image, "snapshots/texture.png");
  });
  it("writeTexture respects TypedArray byteOffset (issue #328)", async () => {
    const result = await client.eval(({ device }) => {
      const width = 64; // Use 64 so bytesPerRow (256) is aligned
      const height = 1;
      const bytesPerPixel = 4; // rgba8unorm
      const bytesPerRow = width * bytesPerPixel; // 256 bytes (aligned)
      const layerSize = bytesPerRow * height; // 256 bytes per layer

      // Create a buffer with 2 layers of data
      const bigBuffer = new ArrayBuffer(layerSize * 2); // 512 bytes total
      const fullView = new Uint8Array(bigBuffer);

      // Fill layer 0 (offset 0) with red pixels (255, 0, 0, 255)
      for (let i = 0; i < layerSize; i += 4) {
        fullView[i] = 255; // R
        fullView[i + 1] = 0; // G
        fullView[i + 2] = 0; // B
        fullView[i + 3] = 255; // A
      }

      // Fill layer 1 (offset 256) with green pixels (0, 255, 0, 255)
      for (let i = layerSize; i < layerSize * 2; i += 4) {
        fullView[i] = 0; // R
        fullView[i + 1] = 255; // G
        fullView[i + 2] = 0; // B
        fullView[i + 3] = 255; // A
      }

      // Create a view starting at layer 1 (byteOffset = 256)
      const layer1View = new Uint8Array(bigBuffer, layerSize, layerSize);

      // Create texture
      const texture = device.createTexture({
        size: [width, height],
        format: "rgba8unorm",
        usage: GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST,
      });

      // Write using the view with byteOffset - should write green pixels
      device.queue.writeTexture(
        { texture },
        layer1View, // This view has byteOffset=256
        { bytesPerRow },
        { width, height },
      );

      // Read back the texture
      const outputBuffer = device.createBuffer({
        size: layerSize,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      });

      const commandEncoder = device.createCommandEncoder();
      commandEncoder.copyTextureToBuffer(
        { texture },
        { buffer: outputBuffer, bytesPerRow },
        [width, height],
      );
      device.queue.submit([commandEncoder.finish()]);

      return outputBuffer.mapAsync(GPUMapMode.READ).then(() => {
        const data = new Uint8Array(outputBuffer.getMappedRange());
        // Check the first pixel - should be green (0, 255, 0, 255)
        const pixel = [data[0], data[1], data[2], data[3]];
        outputBuffer.unmap();
        return pixel;
      });
    });
    // Should be green (from layer 1), not red (from layer 0)
    expect(result).toEqual([0, 255, 0, 255]);
  });
  it("renders with transient MSAA and depth attachments", async () => {
    const result = await client.eval(
      ({ device, shaders: { triangleVertWGSL, redFragWGSL } }) => {
        const size = 64;
        const bytesPerRow = 256;
        device.pushErrorScope("validation");
        const target = device.createTexture({
          size: [size, size],
          format: "rgba8unorm",
          usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
        });
        const usage =
          GPUTextureUsage.RENDER_ATTACHMENT |
          GPUTextureUsage.TRANSIENT_ATTACHMENT;
        const color = device.createTexture({
          size: [size, size],
          sampleCount: 4,
          format: "rgba8unorm",
          usage,
        });
        const depth = device.createTexture({
          size: [size, size],
          sampleCount: 4,
          format: "depth24plus",
          usage,
        });
        const pipeline = device.createRenderPipeline({
          layout: "auto",
          vertex: {
            module: device.createShaderModule({ code: triangleVertWGSL }),
          },
          fragment: {
            module: device.createShaderModule({ code: redFragWGSL }),
            targets: [{ format: "rgba8unorm" }],
          },
          depthStencil: {
            format: "depth24plus",
            depthWriteEnabled: true,
            depthCompare: "less",
          },
          multisample: { count: 4 },
        });
        const encoder = device.createCommandEncoder();
        // The content of a transient attachment only lives in the pass: it is
        // cleared and discarded, and the color is resolved into the target.
        const pass = encoder.beginRenderPass({
          colorAttachments: [
            {
              view: color.createView(),
              resolveTarget: target.createView(),
              clearValue: [0, 0, 1, 1],
              loadOp: "clear",
              storeOp: "discard",
            },
          ],
          depthStencilAttachment: {
            view: depth.createView(),
            depthClearValue: 1,
            depthLoadOp: "clear",
            depthStoreOp: "discard",
          },
        });
        pass.setPipeline(pipeline);
        pass.draw(3);
        pass.end();
        const output = device.createBuffer({
          size: bytesPerRow * size,
          usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
        });
        encoder.copyTextureToBuffer(
          { texture: target },
          { buffer: output, bytesPerRow },
          [size, size],
        );
        device.queue.submit([encoder.finish()]);
        return device.popErrorScope().then((error) => {
          if (error) {
            throw new Error(error.message);
          }
          return output.mapAsync(GPUMapMode.READ).then(() => {
            const data = new Uint8Array(output.getMappedRange());
            const pixel = (x: number, y: number) =>
              Array.from(
                data.slice(
                  y * bytesPerRow + x * 4,
                  y * bytesPerRow + x * 4 + 4,
                ),
              );
            return {
              usages: [color.usage, depth.usage],
              center: pixel(size / 2, size / 2),
              corner: pixel(0, 0),
            };
          });
        });
      },
    );
    expect(result).toEqual({
      usages: [48, 48],
      center: [255, 0, 0, 255],
      corner: [0, 0, 255, 255],
    });
  });
  it("rejects a transient attachment that is also sampled", async () => {
    // Fails if the flag is missing from GPUTextureUsage: the usage is then the
    // valid RENDER_ATTACHMENT | TEXTURE_BINDING.
    const isValidationError = await client.eval(({ device }) => {
      device.pushErrorScope("validation");
      device.createTexture({
        size: [4, 4],
        format: "rgba8unorm",
        usage:
          GPUTextureUsage.RENDER_ATTACHMENT |
          GPUTextureUsage.TRANSIENT_ATTACHMENT |
          GPUTextureUsage.TEXTURE_BINDING,
      });
      return device
        .popErrorScope()
        .then((error) => error instanceof GPUValidationError);
    });
    expect(isValidationError).toBe(true);
  });
});
