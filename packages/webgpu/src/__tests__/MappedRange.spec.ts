/* eslint-disable @typescript-eslint/no-explicit-any */
/* eslint-disable prefer-destructuring */
import { client } from "./setup";

// What the ArrayBuffer of getMappedRange() is to the buffer it came from
// (issue #639). On the web unmap() and destroy() detach it. Here it cannot be
// detached, so a view outlives the mapping: it must then be cut off from the
// buffer, and never point at memory the GPU has taken back.
type Scenario =
  | "writeAfterUnmap"
  | "writeAfterUnmapStaged"
  | "readAfterUnmap"
  | "writeToReadMapping"
  | "overlap"
  | "writeMappingStartsFromContents"
  | "readAgain"
  | "refusedMapAsync"
  | "partialRange"
  | "useAfterDestroy";

interface Result {
  // The buffer's contents at the end, as the GPU sees them.
  values: number[];
  // What a view showed, where the scenario looks at one.
  seen: number[];
  // Whether the call the scenario expects to be refused was refused.
  threw: boolean;
}

const run = (name: Scenario) =>
  client.eval<{ scenario: Scenario }, Result>(
    ({ device, scenario }) => {
      const queue = device.queue;
      const result = (values: number[], seen: number[], threw: boolean) => ({
        values,
        seen,
        threw,
      });
      // The contents of a buffer, as the GPU sees them.
      const read = (buffer: GPUBuffer) => {
        const target = device.createBuffer({
          size: buffer.size,
          usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
        });
        const encoder = device.createCommandEncoder();
        encoder.copyBufferToBuffer(buffer, 0, target, 0, buffer.size);
        queue.submit([encoder.finish()]);
        return target.mapAsync(GPUMapMode.READ).then(() => {
          const values = Array.from(new Uint32Array(target.getMappedRange()));
          target.destroy();
          return values;
        });
      };
      // A buffer that holds 1, 2, 3, 4 and can be mapped for reading, which is
      // then the only way to look at its contents.
      const readable = () => {
        const buffer = device.createBuffer({
          size: 16,
          usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
        });
        queue.writeBuffer(buffer, 0, new Uint32Array([1, 2, 3, 4]));
        return buffer;
      };
      const mapAndRead = (buffer: GPUBuffer) =>
        buffer.mapAsync(GPUMapMode.READ).then(() => {
          const values = Array.from(new Uint32Array(buffer.getMappedRange()));
          buffer.unmap();
          return values;
        });

      if (
        scenario === "writeAfterUnmap" ||
        scenario === "writeAfterUnmapStaged"
      ) {
        // A buffer that cannot be mapped again is mapped at creation through
        // a staging buffer, which unmap() gives back.
        const buffer = device.createBuffer({
          size: 16,
          usage:
            scenario === "writeAfterUnmap"
              ? GPUBufferUsage.MAP_WRITE | GPUBufferUsage.COPY_SRC
              : GPUBufferUsage.COPY_SRC,
          mappedAtCreation: true,
        });
        const view = new Uint32Array(buffer.getMappedRange());
        view.set([1, 2, 3, 4]);
        buffer.unmap();
        view[0] = 99;
        return read(buffer).then((values) => result(values, [], false));
      }

      if (scenario === "readAfterUnmap") {
        const buffer = readable();
        return buffer.mapAsync(GPUMapMode.READ).then(() => {
          const view = new Uint32Array(buffer.getMappedRange());
          const before = Array.from(view);
          buffer.unmap();
          queue.writeBuffer(buffer, 0, new Uint32Array([5, 6, 7, 8]));
          return queue.onSubmittedWorkDone().then(() => {
            // What the view shows once the GPU holds other data. A detached
            // view (the web) is empty, and cannot be iterated.
            const after = view.length === 0 ? [] : Array.from(view);
            return mapAndRead(buffer).then((values) =>
              result(values, before.concat(after), false),
            );
          });
        });
      }

      if (scenario === "writeToReadMapping") {
        const buffer = readable();
        return buffer
          .mapAsync(GPUMapMode.READ)
          .then(() => {
            new Uint32Array(buffer.getMappedRange())[0] = 99;
            buffer.unmap();
            return mapAndRead(buffer);
          })
          .then((values) => result(values, [], false));
      }

      if (scenario === "overlap") {
        const buffer = device.createBuffer({
          size: 32,
          usage: GPUBufferUsage.COPY_SRC,
          mappedAtCreation: true,
        });
        const first = new Uint32Array(buffer.getMappedRange(0, 16));
        let threw = false;
        try {
          buffer.getMappedRange(8, 16);
        } catch (e) {
          threw = true;
        }
        const second = new Uint32Array(buffer.getMappedRange(16, 16));
        first.set([1, 2, 3, 4]);
        second.set([5, 6, 7, 8]);
        buffer.unmap();
        return read(buffer).then((values) => result(values, [], threw));
      }

      if (scenario === "writeMappingStartsFromContents") {
        const buffer = device.createBuffer({
          size: 16,
          usage: GPUBufferUsage.MAP_WRITE | GPUBufferUsage.COPY_SRC,
          mappedAtCreation: true,
        });
        new Uint32Array(buffer.getMappedRange()).set([1, 2, 3, 4]);
        buffer.unmap();
        return buffer.mapAsync(GPUMapMode.WRITE).then(() => {
          const view = new Uint32Array(buffer.getMappedRange());
          const seen = Array.from(view);
          view[0] = 9;
          buffer.unmap();
          return read(buffer).then((values) => result(values, seen, false));
        });
      }

      if (scenario === "readAgain") {
        // Read mappings of a buffer share their memory: each one must show
        // what the buffer holds then, range by range.
        const buffer = readable();
        return buffer.mapAsync(GPUMapMode.READ).then(() => {
          const first = Array.from(new Uint32Array(buffer.getMappedRange()));
          buffer.unmap();
          queue.writeBuffer(buffer, 0, new Uint32Array([5, 6, 7, 8]));
          return buffer.mapAsync(GPUMapMode.READ).then(() => {
            const tail = Array.from(
              new Uint32Array(buffer.getMappedRange(8, 8)),
            );
            const head = Array.from(
              new Uint32Array(buffer.getMappedRange(0, 8)),
            );
            buffer.unmap();
            return result(head.concat(tail), first, false);
          });
        });
      }

      if (scenario === "refusedMapAsync") {
        const buffer = device.createBuffer({
          size: 16,
          usage: GPUBufferUsage.MAP_WRITE | GPUBufferUsage.COPY_SRC,
        });
        return buffer.mapAsync(GPUMapMode.WRITE).then(() => {
          new Uint32Array(buffer.getMappedRange()).set([1, 2, 3, 4]);
          // Refused: the buffer is mapped already. It stays mapped for
          // writing, whatever this call asked for.
          device.pushErrorScope("validation");
          return buffer
            .mapAsync(GPUMapMode.READ)
            .then(
              () => false,
              () => true,
            )
            .then((threw) =>
              device.popErrorScope().then(() => {
                buffer.unmap();
                return read(buffer).then((values) => result(values, [], threw));
              }),
            );
        });
      }

      if (scenario === "partialRange") {
        const buffer = device.createBuffer({
          size: 32,
          usage: GPUBufferUsage.COPY_SRC,
          mappedAtCreation: true,
        });
        new Uint32Array(buffer.getMappedRange(8, 8)).set([7, 8]);
        buffer.unmap();
        return read(buffer).then((values) => result(values, [], false));
      }

      // useAfterDestroy: the snippet of the issue, then a buffer destroyed
      // while it is still mapped. Nothing to compare: the writes must find
      // memory that is still there (or, on the web, a detached view, which
      // ignores them).
      const unmapped = device.createBuffer({
        size: 16,
        usage: GPUBufferUsage.MAP_WRITE | GPUBufferUsage.COPY_SRC,
        mappedAtCreation: true,
      });
      const first = new Uint32Array(unmapped.getMappedRange());
      unmapped.unmap();
      unmapped.destroy();
      const mapped = device.createBuffer({
        size: 1 << 20,
        usage: GPUBufferUsage.VERTEX,
        mappedAtCreation: true,
      });
      const second = new Uint32Array(mapped.getMappedRange());
      mapped.destroy();
      return queue.onSubmittedWorkDone().then(() => {
        for (let i = 0; i < first.length; i++) {
          first[i] = 1;
        }
        for (let i = 0; i < second.length; i++) {
          second[i] = 2;
        }
        return result([], [], false);
      });
    },
    { scenario: name },
  );

describe("Mapped range", () => {
  it("a write through a view after unmap() does not reach the buffer", async () => {
    const { values } = await run("writeAfterUnmap");
    expect(values).toEqual([1, 2, 3, 4]);
  });

  it("nor does it for a buffer mapped at creation through a staging buffer", async () => {
    const { values } = await run("writeAfterUnmapStaged");
    expect(values).toEqual([1, 2, 3, 4]);
  });

  it("a view of a read mapping does not follow the buffer after unmap()", async () => {
    const { values, seen } = await run("readAfterUnmap");
    expect(values).toEqual([5, 6, 7, 8]);
    expect(seen.slice(0, 4)).toEqual([1, 2, 3, 4]);
    // What the view shows afterwards: what it showed before, or nothing where
    // the ArrayBuffer is detached (the web).
    expect([[1, 2, 3, 4], []]).toContainEqual(seen.slice(4));
  });

  it("a write to a read mapping is not written to the buffer", async () => {
    const { values } = await run("writeToReadMapping");
    expect(values).toEqual([1, 2, 3, 4]);
  });

  it("refuses a range that overlaps one already handed out", async () => {
    const { values, threw } = await run("overlap");
    expect(threw).toBe(true);
    expect(values).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it("a write mapping starts from the contents of the buffer", async () => {
    const { values, seen } = await run("writeMappingStartsFromContents");
    expect(seen).toEqual([1, 2, 3, 4]);
    expect(values).toEqual([9, 2, 3, 4]);
  });

  it("a later read mapping shows what the buffer holds then", async () => {
    const { values, seen } = await run("readAgain");
    expect(seen).toEqual([1, 2, 3, 4]);
    expect(values).toEqual([5, 6, 7, 8]);
  });

  it("a refused mapAsync() leaves the mapping as it is", async () => {
    const { values, threw } = await run("refusedMapAsync");
    expect(threw).toBe(true);
    expect(values).toEqual([1, 2, 3, 4]);
  });

  it("writes only the range that was asked for", async () => {
    const { values } = await run("partialRange");
    expect(values).toEqual([0, 0, 7, 8, 0, 0, 0, 0]);
  });

  it("a view can still be used after destroy()", async () => {
    const { threw } = await run("useAfterDestroy");
    expect(threw).toBe(false);
  });

  // Same reading as in MemoryPressure.spec.ts: Hermes only, null elsewhere.
  it("charges a mapped range to the Hermes GC", async () => {
    const result = await client.eval<
      Record<string, unknown>,
      { delta: number; size: number } | null
    >(({ device }) => {
      const hermes = (globalThis as any).HermesInternal;
      if (!hermes?.getInstrumentedStats) {
        return null;
      }
      const externalBytes = (): number =>
        hermes.getInstrumentedStats().js_externalBytes;
      const size = 16 * 1024 * 1024;
      // A GC between the two readings skews the delta, so retry a few times
      // and keep the exact match.
      let delta = 0;
      for (let attempt = 0; attempt < 5; attempt++) {
        const buffer = device.createBuffer({
          size,
          usage: GPUBufferUsage.VERTEX,
          mappedAtCreation: true,
        });
        const before = externalBytes();
        const range = buffer.getMappedRange();
        delta = externalBytes() - before;
        buffer.destroy();
        if (delta === range.byteLength) {
          break;
        }
      }
      return { delta, size };
    });
    if (result === null) {
      return;
    }
    expect(result.delta).toBe(result.size);
  });

  // Read mappings are served from one block, kept with the buffer: it is
  // charged with the buffer, and a mapping adds nothing.
  it("charges a readable buffer with the block its ranges are read from", async () => {
    const result = await client.eval<
      Record<string, unknown>,
      { created: number; mapped: number; size: number } | null
    >(({ device }) => {
      const hermes = (globalThis as any).HermesInternal;
      if (!hermes?.getInstrumentedStats) {
        return null;
      }
      const externalBytes = (): number =>
        hermes.getInstrumentedStats().js_externalBytes;
      const size = 16 * 1024 * 1024;
      const attempt = (
        left: number,
      ): Promise<{ created: number; mapped: number; size: number }> => {
        const before = externalBytes();
        const buffer = device.createBuffer({
          size,
          usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
        });
        const created = externalBytes() - before;
        return buffer.mapAsync(GPUMapMode.READ).then(() => {
          const beforeRange = externalBytes();
          const range = buffer.getMappedRange();
          const mapped = externalBytes() - beforeRange;
          buffer.unmap();
          buffer.destroy();
          // A GC between two readings skews them, so retry a few times and
          // keep the exact match.
          if (
            left === 0 ||
            (created === 2 * range.byteLength && mapped === 0)
          ) {
            return { created, mapped, size };
          }
          return attempt(left - 1);
        });
      };
      return attempt(4);
    });
    if (result === null) {
      return;
    }
    expect(result.created).toBe(2 * result.size);
    expect(result.mapped).toBe(0);
  });
});
