/* eslint-disable @typescript-eslint/no-explicit-any */
/* eslint-disable prefer-destructuring */
import { client } from "./setup";

// How promises for GPU work settle while other work is in flight (issues #637
// and #638). A compute pass keeps the GPU busy for a while (at least
// `minBusyMs`, found by doubling its loop count), and each scenario looks at
// what happens meanwhile.
type Scenario =
  | "submitDuringWorkDone"
  | "submitDuringMap"
  | "mapBehindWorkDone"
  | "pipelineBehindWorkDone";

interface Result {
  // How long the GPU took for the busy pass, from its submit.
  busyMs: number;
  // submit*: how long the next queue.submit() took. *BehindWorkDone: when the
  // other promise settled, from the busy pass's submit.
  probeMs: number;
  // The promises in the order they settled.
  order: string[];
}

const run = (name: Scenario) =>
  client.eval<{ scenario: Scenario; minBusyMs: number; nonce: number }, Result>(
    ({ device, scenario, minBusyMs, nonce }) => {
      const N = 1 << 18;
      const queue = device.queue;
      const now = () => performance.now();
      const module = device.createShaderModule({
        code: `
struct Params { iterations: u32 }
@group(0) @binding(0) var<storage, read_write> data: array<u32>;
@group(0) @binding(1) var<uniform> params: Params;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  var x = data[i] + i;
  for (var k = 0u; k < params.iterations; k++) {
    x = x * 1664525u + 1013904223u;
    x = x ^ (x >> 13u);
  }
  data[i] = x;
}`,
      });
      const pipeline = device.createComputePipeline({
        layout: "auto",
        compute: { module, entryPoint: "main" },
      });
      const data = device.createBuffer({
        size: N * 4,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
      });
      const params = device.createBuffer({
        size: 16,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      const bindGroup = device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: data } },
          { binding: 1, resource: { buffer: params } },
        ],
      });
      const small = device.createBuffer({
        size: 16,
        usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
      });
      const makeReadback = () =>
        device.createBuffer({
          size: 16,
          usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
        });
      const busyReadback = makeReadback();
      const earlyReadback = makeReadback();
      const scratch = makeReadback();

      const busy = () => {
        const enc = device.createCommandEncoder();
        const pass = enc.beginComputePass();
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, bindGroup);
        pass.dispatchWorkgroups(N / 64);
        pass.end();
        enc.copyBufferToBuffer(data, 0, busyReadback, 0, 16);
        return enc.finish();
      };
      const copyTo = (target: GPUBuffer) => {
        const enc = device.createCommandEncoder();
        enc.copyBufferToBuffer(small, 0, target, 0, 16);
        return enc.finish();
      };
      const setIterations = (iterations: number) =>
        queue.writeBuffer(params, 0, new Uint32Array([iterations, 0, 0, 0]));
      // A pipeline Dawn has not compiled yet, whatever ran before: its shader
      // is like no other.
      const compile = (salt: number) =>
        device.createComputePipelineAsync({
          layout: "auto",
          compute: {
            module: device.createShaderModule({
              code: `
@group(0) @binding(0) var<storage, read_write> data: array<u32>;
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  data[id.x] = data[id.x] * ${nonce + salt}u + id.x;
}`,
            }),
            entryPoint: "main",
          },
        });

      // Confirm the duration at the same loop count before using it. The
      // first pass can include setup, and a mobile GPU can change clock
      // speeds under load. A single slow sample can leave too little work
      // in flight for the probe.
      const calibrate = (
        iterations: number,
        busyMs: number,
        confirming = false,
      ): Promise<number> => {
        setIterations(iterations);
        const commands = [busy(), copyTo(earlyReadback)];
        const start = now();
        queue.submit(commands);
        return queue.onSubmittedWorkDone().then(() => {
          if (iterations >= 1 << 22) {
            return iterations;
          }
          if (now() - start >= busyMs) {
            return confirming
              ? iterations
              : calibrate(iterations, busyMs, true);
          }
          return calibrate(iterations * 2, busyMs);
        });
      };
      // The busy pass has to outlast a pipeline's compilation by far, however
      // slow the machine is at both.
      const compileStart = now();
      const compiled =
        scenario === "pipelineBehindWorkDone"
          ? compile(0).then(() => now() - compileStart)
          : Promise.resolve(0);

      return compiled
        .then((compileMs) => calibrate(16, Math.max(minBusyMs, 8 * compileMs)))
        .then(() => {
          const order: string[] = [];
          let busyMs = -1;
          let probeMs = -1;
          let start = 0;
          const settled: Promise<any>[] = [];
          if (scenario === "pipelineBehindWorkDone") {
            // The pipeline is Dawn's worker's to compile: its promise must
            // not wait for the GPU, whose promise was asked for first.
            start = now();
            queue.submit([busy()]);
            settled.push(
              queue.onSubmittedWorkDone().then(() => {
                busyMs = now() - start;
                order.push("workDone");
              }),
            );
            settled.push(
              compile(1).then(() => {
                probeMs = now() - start;
                order.push("pipeline");
              }),
            );
          } else if (scenario === "mapBehindWorkDone") {
            // The map waits for the copy alone, submitted first: it must not
            // wait for the busy pass submitted after it, whose promise was
            // asked for first.
            queue.submit([copyTo(earlyReadback)]);
            start = now();
            queue.submit([busy()]);
            settled.push(
              queue.onSubmittedWorkDone().then(() => {
                busyMs = now() - start;
                order.push("workDone");
              }),
            );
            settled.push(
              earlyReadback.mapAsync(GPUMapMode.READ).then(() => {
                probeMs = now() - start;
                order.push("map");
                earlyReadback.unmap();
              }),
            );
          } else {
            start = now();
            queue.submit([busy()]);
            if (scenario === "submitDuringWorkDone") {
              settled.push(
                queue.onSubmittedWorkDone().then(() => {
                  busyMs = now() - start;
                  order.push("workDone");
                }),
              );
            } else {
              settled.push(
                busyReadback.mapAsync(GPUMapMode.READ).then(() => {
                  busyMs = now() - start;
                  order.push("map");
                  busyReadback.unmap();
                }),
              );
            }
            // Gives whatever watches the promise the time to start watching.
            const spin = now();
            while (now() - spin < 2) {
              // The JS thread must not yield here.
            }
            const next = copyTo(scratch);
            const before = now();
            queue.submit([next]);
            probeMs = now() - before;
          }
          return Promise.all(settled)
            .then(() => queue.onSubmittedWorkDone())
            .then(() => {
              data.destroy();
              return { busyMs, probeMs, order };
            });
        });
    },
    // Shader constants, hence integers that fit in a u32 with room to spare.
    { scenario: name, minBusyMs: 80, nonce: Math.floor(Math.random() * 1e9) },
  );

describe("Async completion", () => {
  it("does not hold up a submit while onSubmittedWorkDone() is pending", async () => {
    const { busyMs, probeMs } = await run("submitDuringWorkDone");
    expect(busyMs).toBeGreaterThan(20);
    // A submit that waits for the GPU takes about as long as the busy pass.
    expect(probeMs).toBeLessThan(busyMs / 4);
  });

  it("does not hold up a submit while mapAsync() is pending", async () => {
    const { busyMs, probeMs } = await run("submitDuringMap");
    expect(busyMs).toBeGreaterThan(20);
    expect(probeMs).toBeLessThan(busyMs / 4);
  });

  it("settles a map as its own work completes, not after work submitted later", async () => {
    const { busyMs, probeMs, order } = await run("mapBehindWorkDone");
    expect(order).toEqual(["map", "workDone"]);
    expect(busyMs).toBeGreaterThan(20);
    expect(probeMs).toBeLessThan(busyMs / 2);
  });

  it("settles a compiled pipeline without waiting for the GPU", async () => {
    const { busyMs, probeMs, order } = await run("pipelineBehindWorkDone");
    expect(order).toEqual(["pipeline", "workDone"]);
    expect(busyMs).toBeGreaterThan(20);
    expect(probeMs).toBeLessThan(busyMs / 2);
  });

  it("settles many promises in flight at once", async () => {
    const result = await client.eval(({ device }) => {
      const count = 200;
      const source = device.createBuffer({
        size: 16,
        usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
      });
      device.queue.writeBuffer(source, 0, new Uint32Array([1, 2, 3, 4]));
      const promises: Promise<number>[] = [];
      for (let i = 0; i < count; i++) {
        const target = device.createBuffer({
          size: 16,
          usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
        });
        const enc = device.createCommandEncoder();
        enc.copyBufferToBuffer(source, 0, target, 0, 16);
        device.queue.submit([enc.finish()]);
        promises.push(
          target.mapAsync(GPUMapMode.READ).then(() => {
            const value = new Uint32Array(target.getMappedRange())[3];
            target.unmap();
            target.destroy();
            return value;
          }),
        );
        promises.push(device.queue.onSubmittedWorkDone().then(() => 4));
      }
      return Promise.all(promises).then((values) => ({
        settled: values.length,
        correct: values.filter((value) => value === 4).length,
      }));
    });
    expect(result).toEqual({ settled: 400, correct: 400 });
  });

  it("settles promises on a device without implicit synchronization", async () => {
    const result = await client.eval(({ gpu }) => {
      return gpu
        .requestAdapter()
        .then((adapter) =>
          adapter!.requestDevice({
            implicitDeviceSynchronization: false,
          } as any),
        )
        .then((device) => {
          const source = device.createBuffer({
            size: 16,
            usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
          });
          device.queue.writeBuffer(source, 0, new Uint32Array([1, 2, 3, 4]));
          const target = device.createBuffer({
            size: 16,
            usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
          });
          const module = device.createShaderModule({
            code: "@compute @workgroup_size(1) fn main() {}",
          });
          const round = (i: number): Promise<number[]> => {
            const enc = device.createCommandEncoder();
            enc.copyBufferToBuffer(source, 0, target, 0, 16);
            device.queue.submit([enc.finish()]);
            return target
              .mapAsync(GPUMapMode.READ)
              .then(() => {
                const values = Array.from(
                  new Uint32Array(target.getMappedRange()),
                );
                target.unmap();
                return device.queue.onSubmittedWorkDone().then(() => values);
              })
              .then((values) => (i > 0 ? round(i - 1) : values));
          };
          return round(20).then((values) =>
            device
              .createComputePipelineAsync({
                layout: "auto",
                compute: { module, entryPoint: "main" },
              })
              .then((pipeline) => {
                const ok = pipeline !== null && pipeline !== undefined;
                device.destroy();
                return { values, pipeline: ok };
              }),
          );
        });
    });
    expect(result).toEqual({ values: [1, 2, 3, 4], pipeline: true });
  });
});
