import { client } from "./setup";

describe("buffer_view", () => {
  it("reads several types out of one buffer", async () => {
    const result = await client.eval(({ device, gpu }) => {
      if (!gpu.wgslLanguageFeatures.has("buffer_view")) {
        return null;
      }
      const module = device.createShaderModule({
        code: /* wgsl */ `
          requires buffer_view;
          struct Header { count: u32, scale: f32 }
          @group(0) @binding(0) var<storage, read> src: buffer;
          @group(0) @binding(1) var<storage, read_write> dst: array<f32>;
          @compute @workgroup_size(1)
          fn main() {
            let header = bufferView<Header>(&src, 0);
            let values = bufferView<vec4f>(&src, 16);
            for (var i = 0u; i < (*header).count; i++) {
              dst[i] = (*values)[i] * (*header).scale;
            }
          }`,
      });
      const pipeline = device.createComputePipeline({
        layout: "auto",
        compute: { module },
      });
      const data = new ArrayBuffer(32);
      new Uint32Array(data).set([4]);
      new Float32Array(data).set([2.5], 1);
      new Float32Array(data).set([1, 2, 3, 4], 4);
      const src = device.createBuffer({
        size: 32,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      device.queue.writeBuffer(src, 0, data);
      const dst = device.createBuffer({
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
            { binding: 0, resource: { buffer: src } },
            { binding: 1, resource: { buffer: dst } },
          ],
        }),
      );
      pass.dispatchWorkgroups(1);
      pass.end();
      encoder.copyBufferToBuffer(dst, 0, output, 0, 16);
      device.queue.submit([encoder.finish()]);
      return output
        .mapAsync(GPUMapMode.READ)
        .then(() => Array.from(new Float32Array(output.getMappedRange())));
    });
    if (result === null) {
      // The reference browser may be older than the feature; Dawn has it.
      expect(["ios", "android"]).not.toContain(client.OS);
      return;
    }
    expect(result).toEqual([2.5, 5, 7.5, 10]);
  });
});
