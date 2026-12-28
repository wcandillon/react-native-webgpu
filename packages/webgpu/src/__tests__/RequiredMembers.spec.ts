import { client } from "./setup";

// WebIDL converts a descriptor before WebGPU sees it: a missing `required`
// member, a sequence of the wrong length or an integer out of its type's range
// is a TypeError at the call site, not a default. These run against the
// reference implementation too, so the expectations are the browser's.
describe("Descriptor conversion", () => {
  it("throws a TypeError for a missing required member", async () => {
    const result = await client.eval(({ device }) => {
      const attempt = (fn: () => unknown) => {
        try {
          fn();
          return "ok";
        } catch (e) {
          return (e as Error).name;
        }
      };
      // The descriptors are wrong on purpose.
      const d = device as unknown as Record<
        string,
        (descriptor?: unknown) => unknown
      >;
      const module = device.createShaderModule({
        code: "@compute @workgroup_size(1) fn main() {}",
      });
      const layout = device.createBindGroupLayout({ entries: [] });
      const compute = { module, entryPoint: "main" };
      return {
        "createBuffer()": attempt(() => d.createBuffer()),
        "buffer.size": attempt(() => d.createBuffer({ usage: 8 })),
        "buffer.usage": attempt(() => d.createBuffer({ size: 16 })),
        "buffer.size undefined": attempt(() =>
          d.createBuffer({ size: undefined, usage: 8 }),
        ),
        "texture.size": attempt(() =>
          d.createTexture({ format: "rgba8unorm", usage: 16 }),
        ),
        "texture.size.width": attempt(() =>
          d.createTexture({
            size: { height: 1 },
            format: "rgba8unorm",
            usage: 16,
          }),
        ),
        "texture.size []": attempt(() =>
          d.createTexture({ size: [], format: "rgba8unorm", usage: 16 }),
        ),
        "texture.size of 4": attempt(() =>
          d.createTexture({
            size: [1, 1, 1, 1],
            format: "rgba8unorm",
            usage: 16,
          }),
        ),
        "texture.format": attempt(() =>
          d.createTexture({ size: [1, 1], usage: 16 }),
        ),
        "layout.entries": attempt(() => d.createBindGroupLayout({})),
        "layout entry.binding": attempt(() =>
          d.createBindGroupLayout({
            entries: [{ visibility: GPUShaderStage.COMPUTE, buffer: {} }],
          }),
        ),
        "bindGroup.layout": attempt(() => d.createBindGroup({ entries: [] })),
        "bindGroup.entries": attempt(() => d.createBindGroup({ layout })),
        "bindGroup entry.resource": attempt(() =>
          d.createBindGroup({ layout, entries: [{ binding: 0 }] }),
        ),
        "buffer binding.buffer": attempt(() =>
          d.createBindGroup({
            layout,
            entries: [{ binding: 0, resource: { offset: 0 } }],
          }),
        ),
        "shader.code": attempt(() => d.createShaderModule({})),
        "pipelineLayout.bindGroupLayouts": attempt(() =>
          d.createPipelineLayout({}),
        ),
        "compute.compute": attempt(() =>
          d.createComputePipeline({ layout: "auto" }),
        ),
        "compute.module": attempt(() =>
          d.createComputePipeline({ layout: "auto", compute: {} }),
        ),
        "compute.layout": attempt(() => d.createComputePipeline({ compute })),
        "render.vertex": attempt(() =>
          d.createRenderPipeline({ layout: "auto" }),
        ),
        "bundle.colorFormats": attempt(() => d.createRenderBundleEncoder({})),
        "querySet.count": attempt(() =>
          d.createQuerySet({ type: "occlusion" }),
        ),
        "querySet.type": attempt(() => d.createQuerySet({ count: 1 })),
        // Nothing is missing here.
        valid: attempt(() =>
          d.createComputePipeline({ layout: "auto", compute }),
        ),
      };
    });
    const { valid, ...missing } = result;
    expect(valid).toBe("ok");
    expect(missing).toEqual(
      Object.fromEntries(Object.keys(missing).map((key) => [key, "TypeError"])),
    );
  });

  it("throws a TypeError for an incomplete color attachment or color", async () => {
    const result = await client.eval(({ device }) => {
      const texture = device.createTexture({
        size: [1, 1],
        format: "rgba8unorm",
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
      });
      const view = texture.createView();
      const attempt = (attachment: unknown) => {
        const encoder = device.createCommandEncoder();
        try {
          encoder
            .beginRenderPass({
              colorAttachments: [attachment as GPURenderPassColorAttachment],
            })
            .end();
          return "ok";
        } catch (e) {
          return (e as Error).name;
        }
      };
      const ops = { loadOp: "clear", storeOp: "store" };
      const clear = (clearValue: unknown) =>
        attempt({ view, loadOp: "clear", storeOp: "store", clearValue });
      const outcomes = {
        view: attempt(ops),
        loadOp: attempt({ view, storeOp: "store" }),
        storeOp: attempt({ view, loadOp: "clear" }),
        twoComponents: clear([1, 0.5]),
        fiveComponents: clear([1, 1, 1, 1, 1]),
        noAlpha: clear({ r: 1, g: 1, b: 1 }),
        array: clear([1, 1, 1, 1]),
        dictionary: clear({ r: 1, g: 1, b: 1, a: 1 }),
      };
      texture.destroy();
      return outcomes;
    });
    expect(result).toEqual({
      view: "TypeError",
      loadOp: "TypeError",
      storeOp: "TypeError",
      twoComponents: "TypeError",
      fiveComponents: "TypeError",
      noAlpha: "TypeError",
      array: "ok",
      dictionary: "ok",
    });
  });

  it("takes baseVertex as a 32-bit integer", async () => {
    const result = await client.eval(({ device }) => {
      const encoder = device.createRenderBundleEncoder({
        colorFormats: ["rgba8unorm"],
      });
      const attempt = (baseVertex: number) => {
        try {
          encoder.drawIndexed(3, 1, 0, baseVertex);
          return "ok";
        } catch (e) {
          return (e as Error).name;
        }
      };
      return [1e12, -1e12, NaN, Infinity, -1, 1.5].map(attempt);
    });
    expect(result).toEqual([
      "TypeError",
      "TypeError",
      "TypeError",
      "TypeError",
      "ok",
      "ok",
    ]);
  });

  it("converts the values of requiredLimits", async () => {
    const result = await client.eval(({ gpu }) => {
      const request = (requiredLimits: Record<string, number>) =>
        gpu
          .requestAdapter()
          .then((adapter) => adapter!.requestDevice({ requiredLimits }))
          .then(
            (device) => {
              device.destroy();
              return "device";
            },
            (error) => error.name as string,
          );
      return Promise.all([
        // Not a GPUSize64
        request({ maxBindGroups: -1 }),
        request({ maxBindGroups: NaN }),
        request({ maxBufferSize: 1e30 }),
        // A GPUSize64 no adapter supports, with 32 bits or more
        request({ maxBindGroups: 2 ** 32 - 1 }),
        request({ maxBindGroups: 2 ** 32 + 1 }),
        request({ maxBufferSize: 2 ** 53 - 1 }),
        // Truncated
        request({ maxBindGroups: 2.5 }),
      ]);
    });
    expect(result).toEqual([
      "TypeError",
      "TypeError",
      "TypeError",
      "OperationError",
      "OperationError",
      "OperationError",
      "device",
    ]);
  });
});
