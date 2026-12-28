import { client } from "./setup";

describe("TextureView", () => {
  it("takes a GPUTexture where a GPUTextureView is expected", async () => {
    const result = await client.eval(({ device }) => {
      const module = device.createShaderModule({
        code: /* wgsl */ `
          @group(0) @binding(0) var source: texture_2d<f32>;
          @vertex
          fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
            var pos = array(vec2f(-1, -1), vec2f(3, -1), vec2f(-1, 3));
            return vec4f(pos[i], 0, 1);
          }
          @fragment
          fn fs() -> @location(0) vec4f {
            return textureLoad(source, vec2u(0), 0);
          }`,
      });
      const pipeline = device.createRenderPipeline({
        layout: "auto",
        vertex: { module },
        fragment: { module, targets: [{ format: "rgba8unorm" }] },
        depthStencil: {
          format: "depth24plus",
          depthWriteEnabled: true,
          depthCompare: "always",
        },
        multisample: { count: 4 },
      });
      const texture = (
        format: GPUTextureFormat,
        usage: number,
        sampleCount = 1,
      ) => device.createTexture({ size: [1, 1], format, usage, sampleCount });
      const attachment = GPUTextureUsage.RENDER_ATTACHMENT;
      const source = texture(
        "rgba8unorm",
        GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      );
      device.queue.writeTexture(
        { texture: source },
        new Uint8Array([10, 20, 30, 255]),
        {},
        [1, 1],
      );
      const target = texture(
        "rgba8unorm",
        attachment | GPUTextureUsage.COPY_SRC,
      );
      const output = device.createBuffer({
        size: 4,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      });
      device.pushErrorScope("validation");
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginRenderPass({
        colorAttachments: [
          {
            view: texture("rgba8unorm", attachment, 4),
            resolveTarget: target,
            loadOp: "clear",
            storeOp: "discard",
          },
        ],
        depthStencilAttachment: {
          view: texture("depth24plus", attachment, 4),
          depthClearValue: 1,
          depthLoadOp: "clear",
          depthStoreOp: "discard",
        },
      });
      pass.setPipeline(pipeline);
      pass.setBindGroup(
        0,
        device.createBindGroup({
          layout: pipeline.getBindGroupLayout(0),
          entries: [{ binding: 0, resource: source }],
        }),
      );
      pass.draw(3);
      pass.end();
      encoder.copyTextureToBuffer(
        { texture: target },
        { buffer: output },
        [1, 1],
      );
      device.queue.submit([encoder.finish()]);
      return device.popErrorScope().then((error) => {
        if (error) {
          throw new Error(error.message);
        }
        return output
          .mapAsync(GPUMapMode.READ)
          .then(() => Array.from(new Uint8Array(output.getMappedRange())));
      });
    });
    expect(result).toEqual([10, 20, 30, 255]);
  });

  it("swizzles the components", async () => {
    const result = await client.eval(({ gpu }) => {
      const feature = "texture-component-swizzle";
      return gpu.requestAdapter().then((adapter) => {
        if (!adapter!.features.has(feature)) {
          return null;
        }
        return adapter!
          .requestDevice({ requiredFeatures: [feature] })
          .then((device) => {
            const pipeline = device.createComputePipeline({
              layout: "auto",
              compute: {
                module: device.createShaderModule({
                  code: /* wgsl */ `
                    @group(0) @binding(0) var source: texture_2d<f32>;
                    @group(0) @binding(1)
                    var<storage, read_write> out: vec4f;
                    @compute @workgroup_size(1)
                    fn main() {
                      out = round(textureLoad(source, vec2u(0), 0) * 255);
                    }`,
                }),
              },
            });
            const texture = device.createTexture({
              size: [1, 1],
              format: "rgba8unorm",
              usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
            });
            device.queue.writeTexture(
              { texture },
              new Uint8Array([10, 20, 30, 40]),
              {},
              [1, 1],
            );
            const storage = device.createBuffer({
              size: 16,
              usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
            });
            const output = device.createBuffer({
              size: 16,
              usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
            });
            const encoder = device.createCommandEncoder();
            const pass = encoder.beginComputePass();
            pass.setPipeline(pipeline);
            pass.setBindGroup(
              0,
              device.createBindGroup({
                layout: pipeline.getBindGroupLayout(0),
                entries: [
                  {
                    binding: 0,
                    resource: texture.createView({ swizzle: "bg01" }),
                  },
                  { binding: 1, resource: storage },
                ],
              }),
            );
            pass.dispatchWorkgroups(1);
            pass.end();
            encoder.copyBufferToBuffer(storage, output);
            device.queue.submit([encoder.finish()]);
            return output.mapAsync(GPUMapMode.READ).then(() => {
              const values = Array.from(
                new Float32Array(output.getMappedRange()),
              );
              device.destroy();
              return values;
            });
          });
      });
    });
    if (result !== null) {
      expect(result).toEqual([30, 20, 0, 255]);
    }
  });

  it("validates the swizzle", async () => {
    const result = await client.eval(({ device }) => {
      const texture = device.createTexture({
        size: [1, 1],
        format: "rgba8unorm",
        usage: GPUTextureUsage.TEXTURE_BINDING,
      });
      const throwsTypeError = (swizzle: string) => {
        try {
          texture.createView({ swizzle });
          return false;
        } catch (e) {
          return e instanceof TypeError;
        }
      };
      device.pushErrorScope("validation");
      const throws = ["rgb", "rgbaa", "rgbx", "", "rgba"].map(throwsTypeError);
      return device
        .popErrorScope()
        .then((error) => ({ throws, error: error?.message ?? null }));
    });
    // "rgba" is the default, and needs no feature.
    expect(result).toEqual({
      throws: [true, true, true, true, false],
      error: null,
    });
  });

  it("restricts the usage of a view", async () => {
    const isValidationError = await client.eval(({ device }) => {
      const texture = device.createTexture({
        size: [1, 1],
        format: "rgba8unorm",
        usage:
          GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT,
      });
      const view = texture.createView({
        usage: GPUTextureUsage.TEXTURE_BINDING,
      });
      device.pushErrorScope("validation");
      const encoder = device.createCommandEncoder();
      encoder
        .beginRenderPass({
          colorAttachments: [{ view, loadOp: "clear", storeOp: "store" }],
        })
        .end();
      encoder.finish();
      return device
        .popErrorScope()
        .then((error) => error instanceof GPUValidationError);
    });
    expect(isValidationError).toBe(true);
  });
});
