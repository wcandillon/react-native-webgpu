import { client } from "./setup";

describe("Immediates", () => {
  it("reports maxImmediateSize", async () => {
    const result = await client.eval(({ device, gpu }) => ({
      limit: device.limits.maxImmediateSize,
      language: gpu.wgslLanguageFeatures.has("immediate_address_space"),
    }));
    expect(result.limit).toBeGreaterThanOrEqual(64);
    // The reference browser runs immediates but does not list the feature.
    if (client.OS === "ios" || client.OS === "android") {
      expect(result.language).toBe(true);
    }
  });

  it("reads immediates in a compute pass", async () => {
    const result = await client.eval(({ device }) => {
      const module = device.createShaderModule({
        code: /* wgsl */ `
          requires immediate_address_space;
          var<immediate> values: vec4u;
          @group(0) @binding(0) var<storage, read_write> out: array<vec4u>;
          @compute @workgroup_size(1)
          fn main(@builtin(num_workgroups) count: vec3u) {
            out[count.x - 1] = values;
          }`,
      });
      const bindGroupLayout = device.createBindGroupLayout({
        entries: [
          {
            binding: 0,
            visibility: GPUShaderStage.COMPUTE,
            buffer: { type: "storage" },
          },
        ],
      });
      const pipeline = device.createComputePipeline({
        layout: device.createPipelineLayout({
          bindGroupLayouts: [bindGroupLayout],
          immediateSize: 16,
        }),
        compute: { module },
      });
      const storage = device.createBuffer({
        size: 48,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
      });
      const output = device.createBuffer({
        size: 48,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      });
      device.pushErrorScope("validation");
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginComputePass();
      pass.setPipeline(pipeline);
      pass.setBindGroup(
        0,
        device.createBindGroup({
          layout: bindGroupLayout,
          entries: [{ binding: 0, resource: storage }],
        }),
      );
      pass.setImmediates(0, new Uint32Array([1, 2, 3, 4]));
      pass.dispatchWorkgroups(1);
      // dataOffset and dataSize are in elements; the rest keeps its value.
      pass.setImmediates(4, new Uint32Array([7, 8, 9, 10]), 1, 2);
      pass.dispatchWorkgroups(2);
      // And in bytes for an ArrayBuffer.
      pass.setImmediates(12, new Uint32Array([11, 12]).buffer, 4, 4);
      pass.dispatchWorkgroups(3);
      pass.end();
      encoder.copyBufferToBuffer(storage, output);
      device.queue.submit([encoder.finish()]);
      return device.popErrorScope().then((error) => {
        if (error) {
          throw new Error(error.message);
        }
        return output
          .mapAsync(GPUMapMode.READ)
          .then(() => Array.from(new Uint32Array(output.getMappedRange())));
      });
    });
    expect(result).toEqual([1, 2, 3, 4, 1, 8, 9, 4, 1, 8, 9, 12]);
  });

  it("reads immediates in a render pass and in a render bundle", async () => {
    const result = await client.eval(({ device }) => {
      const module = device.createShaderModule({
        code: /* wgsl */ `
          requires immediate_address_space;
          var<immediate> color: vec4f;
          @vertex
          fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
            var pos = array(vec2f(-1, -1), vec2f(3, -1), vec2f(-1, 3));
            return vec4f(pos[i], 0, 1);
          }
          @fragment
          fn fs() -> @location(0) vec4f {
            return color;
          }`,
      });
      const pipeline = device.createRenderPipeline({
        layout: device.createPipelineLayout({
          bindGroupLayouts: [],
          immediateSize: 16,
        }),
        vertex: { module },
        fragment: { module, targets: [{ format: "rgba8unorm" }] },
      });
      const texture = device.createTexture({
        size: [2, 1],
        format: "rgba8unorm",
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
      });
      const bundleEncoder = device.createRenderBundleEncoder({
        colorFormats: ["rgba8unorm"],
      });
      bundleEncoder.setPipeline(pipeline);
      bundleEncoder.setImmediates(0, new Float32Array([0, 1, 0, 1]));
      bundleEncoder.draw(3);
      const bundle = bundleEncoder.finish();
      const output = device.createBuffer({
        size: 256,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      });
      device.pushErrorScope("validation");
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginRenderPass({
        colorAttachments: [
          { view: texture.createView(), loadOp: "clear", storeOp: "store" },
        ],
      });
      pass.executeBundles([bundle]);
      pass.setPipeline(pipeline);
      pass.setScissorRect(1, 0, 1, 1);
      pass.setImmediates(0, new Float32Array([1, 0, 0, 1]));
      pass.draw(3);
      pass.end();
      encoder.copyTextureToBuffer(
        { texture },
        { buffer: output, bytesPerRow: 256 },
        [2, 1],
      );
      device.queue.submit([encoder.finish()]);
      return device.popErrorScope().then((error) => {
        if (error) {
          throw new Error(error.message);
        }
        return output
          .mapAsync(GPUMapMode.READ)
          .then(() => Array.from(new Uint8Array(output.getMappedRange(0, 8))));
      });
    });
    expect(result).toEqual([0, 255, 0, 255, 255, 0, 0, 255]);
  });

  it("throws when the range is outside of the data", async () => {
    const result = await client.eval(({ device }) => {
      const pass = device.createCommandEncoder().beginComputePass();
      const throws = (run: () => void) => {
        try {
          run();
          return false;
        } catch {
          return true;
        }
      };
      const data = new Uint32Array(4);
      return [
        throws(() => pass.setImmediates(0, data, 5)),
        throws(() => pass.setImmediates(0, data, 2, 3)),
        throws(() => pass.setImmediates(0, new Uint8Array(6))),
        throws(() => pass.setImmediates(0, data, 4)),
      ];
    });
    expect(result).toEqual([true, true, true, false]);
  });
});
