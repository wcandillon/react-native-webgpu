// What the two passes of tiled.ts are given: a frame, and the triangle that covers
// the canvas. Ported from the figures of https://wcandillon.dev.

/** What a frame is drawn from. */
export interface Frame {
  width: number;
  height: number;
  /** Pixels in a unit of the scene, for the scenes that have units of their own. */
  scale: number;
  /** In seconds. */
  time: number;
}

/** A scene, its GPU objects made. */
export interface Scene {
  draw: (
    encoder: GPUCommandEncoder,
    view: GPUTextureView,
    frame: Frame,
  ) => void;
}

export interface Target {
  device: GPUDevice;
  /** The format of the canvas. */
  format: GPUTextureFormat;
  /** Names the GPU objects, in WebGPU errors and in GPU captures. */
  label: string;
}

/** Makes the GPU objects of a scene. It rejects when a shader does not compile. */
export type Program = (target: Target) => Promise<Scene>;

/** The frame, as a shader reads it. */
export const FRAME = /* wgsl */ `
struct Frame {
  size: vec2f,
  scale: f32,
  time: f32,
}

@group(0) @binding(0) var<uniform> frame: Frame;
`;

/** The uniform buffer behind `FRAME`. */
export const frameUniform = ({ device, label }: Target) => {
  const buffer = device.createBuffer({
    label: `${label}/frame`,
    size: 16,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const write = ({ width, height, scale, time }: Frame) => {
    device.queue.writeBuffer(
      buffer,
      0,
      new Float32Array([width, height, scale, time]),
    );
  };
  return { buffer, write };
};

/** One triangle, larger than the canvas. */
export const COVER = /* wgsl */ `
fn cover(i: u32) -> vec4f {
  let corner = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return vec4f(corner * 2.0 - 1.0, 0.0, 1.0);
}
`;

/** A pipeline that covers the canvas: `code` has a `vertex` and a `fragment`. */
export const coverPipeline = (
  { device, format, label }: Target,
  code: string,
) => {
  const module = device.createShaderModule({ label, code });
  return device.createRenderPipelineAsync({
    label,
    layout: "auto",
    vertex: { module, entryPoint: "vertex" },
    fragment: { module, entryPoint: "fragment", targets: [{ format }] },
  });
};

/** Draws such a pipeline. */
export const drawCover = (
  encoder: GPUCommandEncoder,
  view: GPUTextureView,
  label: string,
  pipeline: GPURenderPipeline,
  bindGroup: GPUBindGroup,
) => {
  const pass = encoder.beginRenderPass({
    label,
    colorAttachments: [
      { view, loadOp: "clear", storeOp: "store", clearValue: [0, 0, 0, 0] },
    ],
  });
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, bindGroup);
  pass.draw(3);
  pass.end();
};

/** A color of CSS, `#rrggbb`: red, green and blue, from 0 to 1. */
export const rgb = (hex: string) =>
  [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255);

/** The same, as WGSL. */
export const wgslColor = (hex: string) => `vec3f(${rgb(hex).join(", ")})`;
