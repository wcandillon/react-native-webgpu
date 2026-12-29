import path from "path";

import { client, fixtureUrl } from "./setup";
import { readIDL } from "./components/webIDL";
import type { IntegerType } from "./components/webIDL";

// Every integer member of every dictionary, as the IDL declares it, with the
// values that are out of its range (see EnforceRange.spec.ts for the rest of
// the conversion). An `[EnforceRange]` member is a TypeError at the call site,
// a `[Clamp]` one takes the closest value.
//
// A dictionary that is new in the IDL needs a call below that takes it.

const UNTESTED: Record<string, string> = {
  GPUCanvasConfiguration: "the context of the tests is not a native one",
};

const idl = readIDL(path.join(__dirname, "assets", "webgpu.idl"));

const outOfRange = ({ bits, signed }: IntegerType) => {
  // A 64-bit integer is limited to what a double holds exactly.
  const max = bits === 64 ? 2 ** 53 - 1 : 2 ** (signed ? bits - 1 : bits) - 1;
  const min = signed ? -max - 1 : 0;
  // JSON has no NaN.
  return ["NaN", "Infinity", String(max + 1), String(min - 1)];
};

const members = idl.dictionaries
  .filter((dictionary) => !(dictionary in UNTESTED))
  .flatMap((dictionary) =>
    idl.dictionary(dictionary).flatMap(({ name, integer }) =>
      integer
        ? [
            {
              dictionary,
              name,
              values: outOfRange(integer),
              conversion: integer.conversion,
            },
          ]
        : [],
    ),
  );

describe("Conversion of the integers of the dictionaries", () => {
  it("throws a TypeError out of the range of the type", async () => {
    const result = await client.eval(
      ({ gpu, imageUrl, dictionaryMembers }) =>
        gpu.requestAdapter().then((adapter) => {
          const timestamps = adapter!.features.has("timestamp-query");
          return Promise.all([
            adapter!.requestDevice({
              requiredFeatures: timestamps ? ["timestamp-query"] : [],
            }),
            fetch(imageUrl)
              .then((response) => response.blob())
              .then((blob) => createImageBitmap(blob)),
          ]).then((created) => {
            // Not destructured: the app has no helper for the arrays here.
            const device = created.at(0) as GPUDevice;
            const bitmap = created.at(1) as ImageBitmap;
            const buffer = device.createBuffer({
              size: 1024,
              usage:
                GPUBufferUsage.COPY_SRC |
                GPUBufferUsage.COPY_DST |
                GPUBufferUsage.UNIFORM,
            });
            const colorTexture = device.createTexture({
              size: [4, 4],
              format: "rgba8unorm",
              usage:
                GPUTextureUsage.RENDER_ATTACHMENT |
                GPUTextureUsage.COPY_DST |
                GPUTextureUsage.TEXTURE_BINDING,
            });
            const depthTexture = device.createTexture({
              size: [4, 4],
              format: "depth24plus-stencil8",
              usage: GPUTextureUsage.RENDER_ATTACHMENT,
            });
            const uniforms = device.createBindGroupLayout({
              entries: [
                {
                  binding: 0,
                  visibility: GPUShaderStage.VERTEX,
                  buffer: {},
                },
              ],
            });
            const module = device.createShaderModule({
              code: `
@vertex fn vs(@location(0) p: vec4f) -> @builtin(position) vec4f { return p; }
@fragment fn fs() -> @location(0) vec4f { return vec4f(1); }`,
            });
            type Integers = Record<string, number>;
            const colorAttachment = (integers: Integers) => ({
              view: colorTexture.createView(),
              loadOp: "clear" as const,
              storeOp: "store" as const,
              ...integers,
            });
            const renderPass = (descriptor: object) =>
              device
                .createCommandEncoder()
                .beginRenderPass({
                  colorAttachments: [colorAttachment({})],
                  ...descriptor,
                })
                .end();
            const pipeline = (
              descriptor: object,
              target: Integers = {},
              layout: Integers = {},
              attribute: Integers = {},
            ) =>
              device.createRenderPipeline({
                layout: "auto",
                vertex: {
                  module,
                  buffers: [
                    {
                      arrayStride: 16,
                      attributes: [
                        {
                          format: "float32x4",
                          offset: 0,
                          shaderLocation: 0,
                          ...attribute,
                        },
                      ],
                      ...layout,
                    },
                  ],
                },
                fragment: {
                  module,
                  targets: [{ format: "rgba8unorm", ...target }],
                },
                ...descriptor,
              });
            const layoutEntry = (entry: object) =>
              device.createBindGroupLayout({
                entries: [
                  {
                    binding: 0,
                    visibility: GPUShaderStage.VERTEX,
                    buffer: {},
                    ...entry,
                  },
                ],
              });
            const bindGroup = (entry: object) =>
              device.createBindGroup({
                layout: uniforms,
                entries: [{ binding: 0, resource: { buffer }, ...entry }],
              });
            const writeTexture = (
              destination: object,
              dataLayout: Integers = {},
            ) =>
              device.queue.writeTexture(
                { texture: colorTexture, ...destination },
                new Uint8Array(64),
                { bytesPerRow: 16, ...dataLayout },
                [1, 1],
              );
            const copyImage = (source: object, destination: object) =>
              device.queue.copyExternalImageToTexture(
                { source: bitmap, ...source },
                { texture: colorTexture, ...destination },
                [1, 1],
              );
            const bundleEncoder = (integers: Integers) =>
              device.createRenderBundleEncoder({
                colorFormats: ["rgba8unorm"],
                ...integers,
              });
            const timestampWrites = (integers: Integers) => ({
              querySet: device.createQuerySet({ type: "timestamp", count: 2 }),
              beginningOfPassWriteIndex: 0,
              ...integers,
            });

            const calls: Record<string, (integers: Integers) => unknown> = {
              GPUBufferDescriptor: (integers) =>
                device.createBuffer({
                  size: 16,
                  usage: GPUBufferUsage.COPY_DST,
                  ...integers,
                }),
              GPUTextureDescriptor: (integers) =>
                device.createTexture({
                  size: [4, 4],
                  format: "rgba8unorm",
                  usage: GPUTextureUsage.COPY_DST,
                  ...integers,
                }),
              GPUTextureViewDescriptor: (integers) =>
                colorTexture.createView(integers),
              GPUSamplerDescriptor: (integers) =>
                device.createSampler(integers),
              GPUBindGroupLayoutEntry: layoutEntry,
              GPUBufferBindingLayout: (integers) =>
                layoutEntry({ buffer: integers }),
              GPUBindGroupEntry: bindGroup,
              GPUBufferBinding: (integers) =>
                bindGroup({ resource: { buffer, ...integers } }),
              GPUPipelineLayoutDescriptor: (integers) =>
                device.createPipelineLayout({
                  bindGroupLayouts: [],
                  ...integers,
                }),
              GPUMultisampleState: (integers) =>
                pipeline({ multisample: integers }),
              GPUColorTargetState: (integers) => pipeline({}, integers),
              GPUDepthStencilState: (integers) =>
                pipeline({
                  depthStencil: {
                    format: "depth24plus-stencil8",
                    depthWriteEnabled: false,
                    depthCompare: "always",
                    ...integers,
                  },
                }),
              GPUVertexBufferLayout: (integers) => pipeline({}, {}, integers),
              GPUVertexAttribute: (integers) => pipeline({}, {}, {}, integers),
              GPUTexelCopyBufferLayout: (integers) =>
                writeTexture({}, integers),
              GPUTexelCopyBufferInfo: (integers) =>
                device
                  .createCommandEncoder()
                  .copyBufferToTexture(
                    { buffer, bytesPerRow: 256, ...integers },
                    { texture: colorTexture },
                    [1, 1],
                  ),
              GPUTexelCopyTextureInfo: writeTexture,
              GPUCopyExternalImageDestInfo: (integers) =>
                copyImage({}, integers),
              GPUComputePassTimestampWrites: (integers) =>
                device
                  .createCommandEncoder()
                  .beginComputePass({
                    timestampWrites: timestampWrites(integers),
                  })
                  .end(),
              GPURenderPassTimestampWrites: (integers) =>
                renderPass({ timestampWrites: timestampWrites(integers) }),
              GPURenderPassDescriptor: renderPass,
              GPURenderPassColorAttachment: (integers) =>
                renderPass({ colorAttachments: [colorAttachment(integers)] }),
              GPURenderPassDepthStencilAttachment: (integers) =>
                renderPass({
                  depthStencilAttachment: {
                    view: depthTexture.createView(),
                    depthClearValue: 1,
                    depthLoadOp: "clear",
                    depthStoreOp: "store",
                    stencilLoadOp: "clear",
                    stencilStoreOp: "store",
                    ...integers,
                  },
                }),
              GPURenderPassLayout: bundleEncoder,
              GPURenderBundleEncoderDescriptor: bundleEncoder,
              GPUQuerySetDescriptor: (integers) =>
                device.createQuerySet({
                  type: "occlusion",
                  count: 1,
                  ...integers,
                }),
              GPUOrigin2DDict: (integers) =>
                copyImage({ origin: integers }, {}),
              GPUOrigin3DDict: (integers) => writeTexture({ origin: integers }),
              GPUExtent3DDict: (integers) =>
                device.createTexture({
                  size: { width: 4, ...integers },
                  format: "rgba8unorm",
                  usage: GPUTextureUsage.COPY_DST,
                }),
            };

            const attempt = (dictionary: string, integers: Integers) => {
              if (!timestamps && dictionary.endsWith("TimestampWrites")) {
                return "skipped";
              }
              try {
                calls[dictionary](integers);
                return "ok";
              } catch (e) {
                return (e as Error).name;
              }
            };
            // Only what the calls throw matters here.
            device.pushErrorScope("validation");
            const results = dictionaryMembers.map((member) => {
              const { dictionary } = member;
              return {
                key: `${dictionary}.${member.name}`,
                conversion: member.conversion,
                hasCall: dictionary in calls,
                without: attempt(dictionary, {}),
                with: member.values.map((value) =>
                  attempt(dictionary, { [member.name]: Number(value) }),
                ),
              };
            });
            return device.popErrorScope().then(() => {
              device.destroy();
              return results;
            });
          });
        }),
      {
        dictionaryMembers: members,
        imageUrl: fixtureUrl("opaque-gradient.png"),
      },
    );
    expect(result.length).toBeGreaterThan(40);
    expect(result.filter(({ hasCall }) => !hasCall)).toEqual([]);
    const tested = result.filter(({ without }) => without !== "skipped");
    // The call itself is fine, so what it throws is about the member.
    expect(tested.filter(({ without }) => without !== "ok")).toEqual([]);
    expect(
      tested.filter(({ conversion, with: outcomes }) =>
        outcomes.some(
          (outcome) =>
            outcome !== (conversion === "EnforceRange" ? "TypeError" : "ok"),
        ),
      ),
    ).toEqual([]);
  });

  it("clamps maxAnisotropy", async () => {
    const result = await client.eval(({ device }) =>
      Promise.all(
        [-5, NaN, 0.5, 1.5, 100000, Infinity].map((maxAnisotropy) => {
          device.pushErrorScope("validation");
          device.createSampler({
            magFilter: "linear",
            minFilter: "linear",
            mipmapFilter: "linear",
            maxAnisotropy,
          });
          return device.popErrorScope().then((error) => error === null);
        }),
      ),
    );
    // 0 is not valid, and 0.5 goes to the even integer.
    expect(result).toEqual([false, false, false, true, true, true]);
  });
});
