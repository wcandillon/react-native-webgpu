import { client } from "./setup";

// The names code tells failures apart by. On the web these are DOMExceptions;
// here they are Errors with the same name.
describe("Error names", () => {
  it("rejects mapAsync() with an AbortError when the buffer is unmapped or destroyed", async () => {
    const result = await client.eval(({ device }) => {
      const create = () =>
        device.createBuffer({
          size: 16,
          usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
        });
      const settle = (promise: Promise<undefined>) =>
        promise.then(
          () => "resolved",
          (error) => error.name as string,
        );
      // Idle buffers, which Dawn maps within the call to mapAsync().
      const unmapped = create();
      const unmapping = settle(unmapped.mapAsync(GPUMapMode.READ));
      const states: string[] = [unmapped.mapState];
      unmapped.unmap();
      states.push(unmapped.mapState);

      const destroyed = create();
      const destroying = settle(destroyed.mapAsync(GPUMapMode.READ));
      destroyed.destroy();

      // The first promise is rejected, the second one is not affected.
      const twice = create();
      const first = settle(twice.mapAsync(GPUMapMode.READ));
      twice.unmap();
      const second = settle(twice.mapAsync(GPUMapMode.READ));

      return Promise.all([unmapping, destroying, first, second]).then(
        (outcomes) => {
          states.push(twice.mapState);
          const { byteLength } = twice.getMappedRange();
          twice.unmap();
          return { outcomes, states, byteLength };
        },
      );
    });
    expect(result).toEqual({
      outcomes: ["AbortError", "AbortError", "AbortError", "resolved"],
      states: ["pending", "unmapped", "mapped"],
      byteLength: 16,
    });
  });

  it("uses OperationError for calls the state does not allow", async () => {
    const result = await client.eval(({ device }) => {
      const nameOf = (fn: () => unknown) => {
        try {
          fn();
          return "ok";
        } catch (e) {
          return (e as Error).name;
        }
      };
      const settle = (promise: Promise<unknown>) =>
        promise.then(
          () => "resolved",
          (error) => error.name as string,
        );
      const buffer = device.createBuffer({
        size: 16,
        usage: GPUBufferUsage.COPY_DST,
      });
      const readable = device.createBuffer({
        size: 16,
        usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
      });
      const unmappedRange = nameOf(() => readable.getMappedRange());
      const mapping = readable.mapAsync(GPUMapMode.READ);
      const pendingRange = nameOf(() => readable.getMappedRange());
      const again = settle(readable.mapAsync(GPUMapMode.READ));
      const writeOffset = nameOf(() =>
        device.queue.writeBuffer(buffer, 0, new Uint8Array(4), 8),
      );
      const writeSize = nameOf(() =>
        device.queue.writeBuffer(buffer, 0, new Uint8Array(3)),
      );
      device.pushErrorScope("validation");
      const notMappable = settle(buffer.mapAsync(GPUMapMode.READ));
      return Promise.all([
        again,
        notMappable,
        mapping,
        device.popErrorScope(),
      ]).then((outcomes) => {
        readable.getMappedRange(0, 8);
        const overlap = nameOf(() => readable.getMappedRange(0, 8));
        readable.unmap();
        // No scope is left.
        return settle(device.popErrorScope()).then((popErrorScope) => ({
          unmappedRange,
          pendingRange,
          writeOffset,
          writeSize,
          again: outcomes[0],
          notMappable: outcomes[1],
          overlap,
          popErrorScope,
        }));
      });
    });
    expect(new Set(Object.values(result))).toEqual(new Set(["OperationError"]));
  });

  it("rejects requestDevice() with a TypeError for an unsupported feature", async () => {
    const result = await client.eval(({ gpu }) =>
      gpu.requestAdapter().then((adapter) => {
        const features: GPUFeatureName[] = [
          "texture-compression-bc",
          "texture-compression-etc2",
          "texture-compression-astc",
          "timestamp-query",
          "shader-f16",
          "subgroups",
          "dual-source-blending",
          "float32-blendable",
        ];
        const unsupported = features.find((f) => !adapter!.features.has(f));
        if (unsupported === undefined) {
          return "TypeError";
        }
        return adapter!.requestDevice({ requiredFeatures: [unsupported] }).then(
          () => "device",
          (error) => error.name as string,
        );
      }),
    );
    expect(result).toBe("TypeError");
  });

  it("throws a RangeError for a buffer that cannot be mapped at creation", async () => {
    const result = await client.eval(({ device }) => {
      const create = (size: number) => {
        try {
          device
            .createBuffer({
              size,
              usage: GPUBufferUsage.COPY_DST,
              mappedAtCreation: true,
            })
            .destroy();
          return "ok";
        } catch (e) {
          return (e as Error).name;
        }
      };
      device.pushErrorScope("validation");
      // More than any address space holds, and not a multiple of 4.
      const outcomes = [create(2 ** 52), create(5), create(8)];
      return device.popErrorScope().then(() => outcomes);
    });
    expect(result).toEqual(["RangeError", "RangeError", "ok"]);
  });
});
