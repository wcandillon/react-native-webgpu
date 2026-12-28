import { client } from "./setup";

describe("Dynamic offsets", () => {
  it.each(["compute", "render", "bundle"] as const)(
    "takes an array or a Uint32Array in a %s encoder",
    async (kind) => {
      const result = await client.eval(
        ({ device, kind: encoderKind }) => {
          const layout = device.createBindGroupLayout({
            entries: [
              {
                binding: 0,
                visibility: GPUShaderStage.COMPUTE | GPUShaderStage.FRAGMENT,
                buffer: { type: "uniform", hasDynamicOffset: true },
              },
              {
                binding: 1,
                visibility: GPUShaderStage.COMPUTE | GPUShaderStage.FRAGMENT,
                buffer: { type: "storage" },
              },
            ],
          });
          const module = device.createShaderModule({
            code: /* wgsl */ `
              @group(0) @binding(0) var<uniform> value: vec4u;
              @group(0) @binding(1) var<storage, read_write> out: vec4u;
              @compute @workgroup_size(1) fn compute() { out = value; }
              @vertex fn vertex(@builtin(vertex_index) i: u32)
                -> @builtin(position) vec4f {
                let p = array(vec2f(-1, -1), vec2f(3, -1), vec2f(-1, 3));
                return vec4f(p[i], 0, 1);
              }
              @fragment fn fragment() -> @location(0) vec4f {
                out = value;
                return vec4f(1);
              }`,
          });
          const pipelineLayout = device.createPipelineLayout({
            bindGroupLayouts: [layout],
          });
          const computePipeline = device.createComputePipeline({
            layout: pipelineLayout,
            compute: { module, entryPoint: "compute" },
          });
          const renderPipeline = device.createRenderPipeline({
            layout: pipelineLayout,
            vertex: { module, entryPoint: "vertex" },
            fragment: {
              module,
              entryPoint: "fragment",
              targets: [{ format: "rgba8unorm" }],
            },
          });
          const target = device.createTexture({
            size: [1, 1],
            format: "rgba8unorm",
            usage: GPUTextureUsage.RENDER_ATTACHMENT,
          });
          // 1, 2 and 3, 256 bytes apart.
          const uniforms = device.createBuffer({
            size: 768,
            usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
          });
          [1, 2, 3].forEach((value, i) =>
            device.queue.writeBuffer(
              uniforms,
              i * 256,
              new Uint32Array(4).fill(value),
            ),
          );

          const run = (...args: [number[]] | [Uint32Array, number, number]) => {
            const storage = device.createBuffer({
              size: 16,
              usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
            });
            const output = device.createBuffer({
              size: 16,
              usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
            });
            const bindGroup = device.createBindGroup({
              layout,
              entries: [
                { binding: 0, resource: { buffer: uniforms, size: 16 } },
                { binding: 1, resource: { buffer: storage } },
              ],
            });
            const setBindGroup = (encoder: GPUBindingCommandsMixin) => {
              if (args.length === 1) {
                encoder.setBindGroup(0, bindGroup, args[0]);
              } else {
                encoder.setBindGroup(0, bindGroup, ...args);
              }
            };
            const encoder = device.createCommandEncoder();
            if (encoderKind === "compute") {
              const pass = encoder.beginComputePass();
              pass.setPipeline(computePipeline);
              setBindGroup(pass);
              pass.dispatchWorkgroups(1);
              pass.end();
            } else {
              const pass = encoder.beginRenderPass({
                colorAttachments: [
                  {
                    view: target.createView(),
                    loadOp: "clear",
                    storeOp: "store",
                  },
                ],
              });
              if (encoderKind === "render") {
                pass.setPipeline(renderPipeline);
                setBindGroup(pass);
                pass.draw(3);
              } else {
                const bundle = device.createRenderBundleEncoder({
                  colorFormats: ["rgba8unorm"],
                });
                bundle.setPipeline(renderPipeline);
                setBindGroup(bundle);
                bundle.draw(3);
                pass.executeBundles([bundle.finish()]);
              }
              pass.end();
            }
            encoder.copyBufferToBuffer(storage, 0, output, 0, 16);
            device.queue.submit([encoder.finish()]);
            return output
              .mapAsync(GPUMapMode.READ)
              .then(() => new Uint32Array(output.getMappedRange())[0]);
          };

          const data = new Uint32Array([0, 256, 512]);
          return Promise.all([
            run([256]),
            // As a sequence, all of it. The view starts inside its buffer.
            run(data.subarray(2) as unknown as number[]),
            // A part of it.
            run(data, 1, 1),
            run(data.subarray(1), 1, 1),
          ]);
        },
        { kind },
      );
      expect(result).toEqual([2, 3, 2, 3]);
    },
  );

  it("checks the range and the type of the offsets", async () => {
    const result = await client.eval(({ device }) => {
      const bindGroup = device.createBindGroup({
        layout: device.createBindGroupLayout({ entries: [] }),
        entries: [],
      });
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginComputePass();
      const data = new Uint32Array(2);
      const nameOf = (call: () => void) => {
        try {
          call();
          return "none";
        } catch (error) {
          return (error as Error).name;
        }
      };
      const names = [
        nameOf(() => pass.setBindGroup(0, bindGroup, data, 2, 0)),
        nameOf(() => pass.setBindGroup(0, bindGroup, data, 1, 2)),
        nameOf(() => pass.setBindGroup(0, bindGroup, data, 3, 0)),
        nameOf(() => pass.setBindGroup(0, bindGroup, data, -1, 1)),
        nameOf(() =>
          pass.setBindGroup(0, bindGroup, 256 as unknown as number[]),
        ),
      ];
      pass.end();
      return names;
    });
    expect(result).toEqual([
      "none",
      "RangeError",
      "RangeError",
      "TypeError",
      "TypeError",
    ]);
  });
});
