import { client } from "./setup";

describe("Compatibility mode", () => {
  it("exposes the per-stage storage limits", async () => {
    const result = await client.eval(({ gpu, device }) => {
      const read = ({ limits }: GPUDevice) => ({
        buffers: limits.maxStorageBuffersPerShaderStage,
        textures: limits.maxStorageTexturesPerShaderStage,
        stages: [
          limits.maxStorageBuffersInVertexStage,
          limits.maxStorageBuffersInFragmentStage,
          limits.maxStorageTexturesInVertexStage,
          limits.maxStorageTexturesInFragmentStage,
        ],
      });
      return gpu
        .requestAdapter({ featureLevel: "compatibility" })
        .then((adapter) => {
          const supported = adapter!.limits.maxStorageBuffersInVertexStage!;
          return adapter!
            .requestDevice({
              requiredLimits: { maxStorageBuffersInVertexStage: supported },
            })
            .then((compat) => {
              const limits = read(compat);
              compat.destroy();
              return { core: read(device), compat: limits, supported };
            });
        });
    });
    const { core, compat, supported } = result;
    // The same limits on a core device.
    expect(core.stages).toEqual([
      core.buffers,
      core.buffers,
      core.textures,
      core.textures,
    ]);
    expect(compat.stages[0]).toBe(supported);
    // The default of a compatibility device: none in the vertex stage.
    expect(compat.stages[2]).toBe(0);
  });

  it("supports textureBindingViewDimension", async () => {
    const result = await client.eval(({ gpu, device }) => {
      const create = (
        target: GPUDevice,
        layers: number,
        textureBindingViewDimension?: GPUTextureViewDimension,
      ) =>
        target.createTexture({
          size: [4, 4, layers],
          format: "rgba8unorm",
          usage: GPUTextureUsage.TEXTURE_BINDING,
          textureBindingViewDimension,
        });
      return gpu
        .requestAdapter({ featureLevel: "compatibility" })
        .then((adapter) => adapter!.requestDevice())
        .then((compat) => {
          const layout = compat.createBindGroupLayout({
            entries: [
              {
                binding: 0,
                visibility: GPUShaderStage.FRAGMENT,
                texture: { viewDimension: "cube" },
              },
            ],
          });
          const bindAsCube = (texture: GPUTexture) => {
            compat.pushErrorScope("validation");
            compat.createBindGroup({
              layout,
              entries: [
                {
                  binding: 0,
                  resource: texture.createView({ dimension: "cube" }),
                },
              ],
            });
            return compat.popErrorScope().then((error) => error === null);
          };
          const cube = create(compat, 6, "cube");
          const array = create(compat, 6);
          return Promise.all([bindAsCube(cube), bindAsCube(array)]).then(
            (canBind) => {
              const dimensions = [
                cube.textureBindingViewDimension,
                array.textureBindingViewDimension,
                create(compat, 1).textureBindingViewDimension,
              ];
              compat.destroy();
              return {
                canBind,
                dimensions,
                core: create(device, 6).textureBindingViewDimension ?? null,
              };
            },
          );
        });
    });
    expect(result).toEqual({
      canBind: [true, false],
      dimensions: ["cube", "2d-array", "2d"],
      core: null,
    });
  });
});
