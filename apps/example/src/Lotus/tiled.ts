import type { Frame, Program } from "./program";
import {
  COVER,
  coverPipeline,
  drawCover,
  FRAME,
  frameUniform,
} from "./program";

// A scene made of many drawings, in two passes. The first one runs once per
// tile of 16 by 16 pixels, and keeps the drawings that can reach it. The
// second one runs once per pixel, and draws only what its tile kept.

/** The side of a tile, in pixels. */
export const TILE = 16;

/** The most drawings a tile keeps: the next ones are left out. */
const ROOM = 32;

interface Tiled {
  /**
   * The WGSL of the scene. It defines:
   * - `struct Drawing`, of `floats` floats;
   * - `fn distanceTo(drawing: Drawing, p: vec2f) -> f32`, in pixels, negative
   *   inside. It never changes faster than `p` moves: the tiles rely on it;
   * - `fn paint(under: vec3f, drawing: Drawing, cover: f32) -> vec3f`, the
   *   color of a pixel once the drawing covers that much of it. A drawing is
   *   opaque: at a cover of 1, nothing is left of `under`;
   * - `const GROUND: vec3f`, what is under the drawings;
   * - `fn finish(color: vec3f) -> vec4f`, what the canvas is given.
   */
  code: string;
  /** The size of a drawing, padding included. */
  floats: number;
  /** How many drawings there are, the same in every frame. */
  count: number;
  /** Writes the drawings of a frame, back to front, one after the other. */
  write: (drawings: Float32Array, frame: Frame) => void;
}

/** What both passes know. */
const COMMON = /* wgsl */ `
${FRAME}

const TILE = ${TILE}.0;
const ROOM = ${ROOM}u;

struct Tile {
  count: u32,
  drawings: array<u32, ROOM>,
}

fn tileGrid() -> vec2u {
  return vec2u(ceil(frame.size / TILE));
}
`;

const PICK = /* wgsl */ `
@group(0) @binding(1) var<storage, read> drawings: array<Drawing>;
@group(0) @binding(2) var<storage, read_write> tiles: array<Tile>;

// From the center of a tile to its corners, and half a pixel for the edge.
const REACH = TILE * 0.7072 + 0.5;

@compute @workgroup_size(8, 8)
fn pick(@builtin(global_invocation_id) id: vec3u) {
  let grid = tileGrid();
  if (any(id.xy >= grid)) {
    return;
  }
  let tile = &tiles[id.y * grid.x + id.x];
  let center = (vec2f(id.xy) + 0.5) * TILE;
  var count = 0u;
  for (var i = 0u; i < arrayLength(&drawings) && count < ROOM; i++) {
    // A variable, not a let: Adreno 8xx GPUs misread a struct that goes straight
    // from a storage buffer to a function, or fail to compile the shader.
    var drawing = drawings[i];
    let distance = distanceTo(drawing, center);
    if (distance < -REACH) {
      // It covers the whole tile: nothing under it shows.
      count = 0u;
    }
    if (distance < REACH) {
      (*tile).drawings[count] = i;
      count++;
    }
  }
  (*tile).count = count;
}
`;

const DRAW = /* wgsl */ `
${COVER}

@group(0) @binding(1) var<storage, read> drawings: array<Drawing>;
@group(0) @binding(2) var<storage, read> tiles: array<Tile>;

@vertex
fn vertex(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  return cover(i);
}

@fragment
fn fragment(@builtin(position) at: vec4f) -> @location(0) vec4f {
  let cell = vec2u(at.xy / TILE);
  let tile = &tiles[cell.y * tileGrid().x + cell.x];
  var color = GROUND;
  for (var i = 0u; i < (*tile).count; i++) {
    // A variable for the same reason as in the first pass.
    var drawing = drawings[(*tile).drawings[i]];
    // An edge is one pixel wide.
    let cover = saturate(0.5 - distanceTo(drawing, at.xy));
    color = paint(color, drawing, cover);
  }
  return finish(color);
}
`;

export const tiled =
  ({ code, floats, count, write }: Tiled): Program =>
  async (target) => {
    const { device, label } = target;
    const names = {
      pick: `${label}/pick`,
      draw: `${label}/draw`,
    };
    const [pick, draw] = await Promise.all([
      device.createComputePipelineAsync({
        label: names.pick,
        layout: "auto",
        compute: {
          module: device.createShaderModule({
            label: names.pick,
            code: `${COMMON}${code}${PICK}`,
          }),
          entryPoint: "pick",
        },
      }),
      coverPipeline(
        { ...target, label: names.draw },
        `${COMMON}${code}${DRAW}`,
      ),
    ]);

    const uniform = frameUniform(target);
    const data = new Float32Array(count * floats);
    const drawings = device.createBuffer({
      label: `${label}/drawings`,
      size: data.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });

    // The tiles, made again when the canvas has more or fewer of them.
    let columns = 0;
    let rows = 0;
    let tiles: GPUBuffer | undefined;
    let groups: { pick: GPUBindGroup; draw: GPUBindGroup };
    const resize = () => {
      tiles?.destroy();
      tiles = device.createBuffer({
        label: `${label}/tiles`,
        size: columns * rows * (1 + ROOM) * 4,
        usage: GPUBufferUsage.STORAGE,
      });
      const frame = { binding: 0, resource: { buffer: uniform.buffer } };
      const scene = { binding: 1, resource: { buffer: drawings } };
      const kept = { binding: 2, resource: { buffer: tiles } };
      const group = (
        name: string,
        pipeline: GPUComputePipeline | GPURenderPipeline,
        entries: GPUBindGroupEntry[],
      ) =>
        device.createBindGroup({
          label: name,
          layout: pipeline.getBindGroupLayout(0),
          entries,
        });
      groups = {
        pick: group(names.pick, pick, [frame, scene, kept]),
        draw: group(names.draw, draw, [frame, scene, kept]),
      };
    };

    return {
      draw: (encoder, view, frame) => {
        const across = Math.ceil(frame.width / TILE);
        const down = Math.ceil(frame.height / TILE);
        if (across !== columns || down !== rows) {
          columns = across;
          rows = down;
          resize();
        }
        uniform.write(frame);
        write(data, frame);
        device.queue.writeBuffer(drawings, 0, data);

        const pass = encoder.beginComputePass({ label: names.pick });
        pass.setPipeline(pick);
        pass.setBindGroup(0, groups.pick);
        pass.dispatchWorkgroups(Math.ceil(columns / 8), Math.ceil(rows / 8));
        pass.end();
        drawCover(encoder, view, names.draw, draw, groups.draw);
      },
    };
  };
