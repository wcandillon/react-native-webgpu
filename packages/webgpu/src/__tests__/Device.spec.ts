import { client } from "./setup";

describe("createBindGroup", () => {
  it("should accept GPUBuffer directly as resource (without wrapper)", async () => {
    const result = await client.eval(({ device }) => {
      // Create a simple compute shader that uses a storage buffer
      const module = device.createShaderModule({
        code: `
          @group(0) @binding(0) var<storage, read> data: array<f32>;
          @compute @workgroup_size(1)
          fn main() {
            let _ = data[0];
          }
        `,
      });

      const pipeline = device.createComputePipeline({
        layout: "auto",
        compute: { module },
      });

      const buffer = device.createBuffer({
        size: 16,
        usage: GPUBufferUsage.STORAGE,
      });

      // Pass GPUBuffer directly as resource (without { buffer: ... } wrapper)
      const bindGroup = device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: buffer }],
      });

      return bindGroup !== null && bindGroup !== undefined;
    });
    expect(result).toBe(true);
  });

  it("should accept GPUBufferBinding object as resource (with wrapper)", async () => {
    const result = await client.eval(({ device }) => {
      const module = device.createShaderModule({
        code: `
          @group(0) @binding(0) var<storage, read> data: array<f32>;
          @compute @workgroup_size(1)
          fn main() {
            let _ = data[0];
          }
        `,
      });

      const pipeline = device.createComputePipeline({
        layout: "auto",
        compute: { module },
      });

      const buffer = device.createBuffer({
        size: 16,
        usage: GPUBufferUsage.STORAGE,
      });

      // Pass GPUBufferBinding object as resource (with { buffer: ... } wrapper)
      const bindGroup = device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: { buffer } }],
      });

      return bindGroup !== null && bindGroup !== undefined;
    });
    expect(result).toBe(true);
  });
});

describe("Device", () => {
  it("returns the same queue on every read", async () => {
    const result = await client.eval(({ device }) => {
      const { queue } = device;
      queue.label = "main queue";
      return {
        same: device.queue === queue,
        label: device.queue.label,
      };
    });
    expect(result).toEqual({ same: true, label: "main queue" });
  });

  it("request device (1)", async () => {
    const result = await client.eval(({ gpu }) =>
      gpu
        .requestAdapter()
        .then((adapter) =>
          adapter!.requestDevice().then((device) => device !== null),
        ),
    );
    expect(result).toBe(true);
  });

  it("request device (2)", async () => {
    const result = await client.eval(({ gpu }) =>
      gpu
        .requestAdapter()
        .then((adapter) =>
          adapter!.requestDevice(undefined).then((device) => device.label),
        ),
    );
    expect(result).toBe("");
  });
  it("request device (3)", async () => {
    const result = await client.eval(({ gpu }) =>
      gpu
        .requestAdapter()
        .then((adapter) =>
          adapter!
            .requestDevice({ label: "MyGPU" })
            .then((device) => device.label),
        ),
    );
    expect(result).toBe("MyGPU");
  });
  it("destroy device (3)", async () => {
    const result = await client.eval(({ gpu }) =>
      gpu.requestAdapter().then((adapter) =>
        adapter!.requestDevice({ label: "MyGPU" }).then((device) => {
          device.destroy();
          return device.lost.then((r) => ({
            reason: r.reason,
            message: r.message,
          }));
        }),
      ),
    );
    expect(["unknown", "destroyed"].includes(result.reason)).toBe(true);
  });

  it("times out device.lost if the device has not been destroyed", async () => {
    const isDeviceLost = await client.eval(({ device }) => {
      const timeout = new Promise((resolve) => {
        setTimeout(() => {
          resolve(false);
        }, 50);
      });

      return Promise.race([device.lost.then(() => true), timeout]);
    });

    expect(isDeviceLost).toBeFalsy();
  });

  // Regression test for #445: a pending device.lost promise must not be a GC
  // root. Before the fix, native code held the promise strongly, so a
  // lost.then() reaction (three.js registers one capturing its whole
  // renderer) pinned the device and every resource wrapper forever, and their
  // external memory pressure accumulated until Hermes OOMed.
  it("releases external memory of a dropped device with a pending lost.then (#445)", async () => {
    const result = await client.eval(({ gpu }) => {
      const getExternal = () => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const hermes = (globalThis as any).HermesInternal;
        return hermes?.getInstrumentedStats?.()?.js_externalBytes ?? 0;
      };
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { gc } = globalThis as any;
      if (typeof gc !== "function" || getExternal() === 0) {
        // Not running on Hermes with GC instrumentation (e.g. web reference
        // run): nothing to measure.
        return Promise.resolve(null);
      }
      // Kept in a separate function so its locals (device, buffer) are not
      // captured by the enclosing environment when we measure afterwards.
      const allocate = () =>
        gpu.requestAdapter().then((adapter) =>
          adapter!.requestDevice().then((device) => {
            const buffer = device.createBuffer({
              size: 64 * 1024 * 1024,
              usage: GPUBufferUsage.VERTEX,
            });
            device.lost.then(() => buffer);
          }),
        );
      gc();
      const baseline = getExternal();
      return allocate().then(
        () =>
          new Promise((resolve) => {
            const allocated = getExternal();
            setTimeout(() => {
              gc();
              resolve({ baseline, allocated, after: getExternal() });
            }, 100);
          }),
      );
    });
    if (result !== null) {
      const { baseline, allocated, after } = result as {
        baseline: number;
        allocated: number;
        after: number;
      };
      expect(allocated - baseline).toBeGreaterThanOrEqual(64 * 1024 * 1024);
      expect(after - baseline).toBeLessThan(8 * 1024 * 1024);
    }
  });

  it("resolves an awaited device.lost when device.destroy is called", async () => {
    const result = await client.eval(({ gpu }) =>
      gpu.requestAdapter().then((adapter) =>
        adapter!.requestDevice({ label: "myGPU2" }).then((device) => {
          setTimeout(() => {
            device.destroy();
          }, 50);

          return device.lost.then((r) => ({
            reason: r.reason,
            message: r.message,
          }));
        }),
      ),
    );

    expect(["unknown", "destroyed"].includes(result.reason)).toBeTruthy();
  });

  it("should have addEventListener method", async () => {
    const result = await client.eval(({ device }) => {
      return typeof device.addEventListener === "function";
    });
    expect(result).toBe(true);
  });

  it("should have removeEventListener method", async () => {
    const result = await client.eval(({ device }) => {
      return typeof device.removeEventListener === "function";
    });
    expect(result).toBe(true);
  });

  it("should call addEventListener without throwing", async () => {
    const result = await client.eval(({ device }) => {
      try {
        device.addEventListener("uncapturederror", () => {});
        return true;
      } catch {
        return false;
      }
    });
    expect(result).toBe(true);
  });

  it("should call removeEventListener without throwing", async () => {
    const result = await client.eval(({ device }) => {
      try {
        const listener = () => {};
        device.addEventListener("uncapturederror", listener);
        device.removeEventListener("uncapturederror", listener);
        return true;
      } catch {
        return false;
      }
    });
    expect(result).toBe(true);
  });

  it("should receive uncapturederror event when validation error occurs", async () => {
    const result = await client.eval(({ gpu }) =>
      gpu.requestAdapter().then((adapter) =>
        adapter!.requestDevice().then((device) => {
          return new Promise<{
            received: boolean;
            eventType: string;
            hasError: boolean;
            errorMessage: string;
          }>((resolve) => {
            // Set a timeout in case the event never fires
            const timeout = setTimeout(() => {
              resolve({
                received: false,
                eventType: "",
                hasError: false,
                errorMessage: "",
              });
            }, 1000);

            device.addEventListener(
              "uncapturederror",
              (event: GPUUncapturedErrorEvent) => {
                clearTimeout(timeout);
                resolve({
                  received: true,
                  eventType: event.type,
                  hasError: event.error !== null && event.error !== undefined,
                  errorMessage: event.error?.message ?? "",
                });
              },
            );

            // Create an uncaptured validation error by using invalid parameters
            // Without pushErrorScope, this error becomes uncaptured
            device.createSampler({
              maxAnisotropy: 0, // Invalid: must be at least 1
            });
            // Chrome holds the error back until something is submitted, here
            // and in the tests below.
            device.queue.submit([]);
          });
        }),
      ),
    );

    expect(result.received).toBe(true);
    expect(result.eventType).toBe("uncapturederror");
    expect(result.hasError).toBe(true);
    expect(result.errorMessage.length).toBeGreaterThan(0);
  });

  it("stops calling a listener once it is removed", async () => {
    const result = await client.eval(({ gpu }) =>
      gpu
        .requestAdapter()
        .then((adapter) => adapter!.requestDevice())
        .then((device) => {
          const calls = { removed: 0, kept: 0, twice: 0, never: 0 };
          const removed = () => {
            calls.removed++;
          };
          const kept = () => {
            calls.kept++;
          };
          const twice = () => {
            calls.twice++;
          };
          const never = () => {
            calls.never++;
          };
          device.addEventListener("uncapturederror", removed);
          device.addEventListener("uncapturederror", kept);
          // A listener is added once, as on any EventTarget.
          device.addEventListener("uncapturederror", twice);
          device.addEventListener("uncapturederror", twice);
          device.removeEventListener("uncapturederror", removed);
          // Removing what does not listen does nothing.
          device.removeEventListener("uncapturederror", never);
          device.removeEventListener("some-other-event", kept);
          return new Promise<typeof calls>((resolve) => {
            // The listeners are called in the order they were added: once
            // the last one has run, the first ones had their chance. The
            // timeout is for an error that never comes, and is cleared so
            // that it does not fire during a later test.
            const settle = () => {
              clearTimeout(timeout);
              device.removeEventListener("uncapturederror", settle);
              device.destroy();
              resolve(calls);
            };
            const timeout = setTimeout(settle, 2000);
            device.addEventListener("uncapturederror", settle);
            device.createSampler({ maxAnisotropy: 0 });
            device.queue.submit([]);
          });
        }),
    );
    expect(result).toEqual({
      removed: 0,
      kept: 1,
      // Dawn's Node binding adds a listener each time it is given.
      twice: client.OS === "node" ? 2 : 1,
      never: 0,
    });
  });

  it("removes listeners while a worklet unboxes the device", async () => {
    if (client.OS !== "ios" && client.OS !== "android") {
      return;
    }
    const result = await client.eval(({ gpu, workletSerialization }) =>
      gpu
        .requestAdapter()
        .then((adapter) => adapter!.requestDevice())
        .then((device) => {
          // The first use on a worklet creates its wrapper on another thread.
          // Even briefly rebinding the device there can lose a removal here.
          const reading = workletSerialization!.gpuMemory(device);
          let stale = 0;
          for (let i = 0; i < 1000; i++) {
            const listener = () => stale++;
            device.addEventListener("uncapturederror", listener);
            device.removeEventListener("uncapturederror", listener);
          }
          return reading.then(
            () =>
              new Promise<number>((resolve) => {
                const done = () => {
                  device.removeEventListener("uncapturederror", done);
                  device.destroy();
                  resolve(stale);
                };
                device.addEventListener("uncapturederror", done);
                device.createSampler({ maxAnisotropy: 0 });
              }),
          );
        }),
    );
    expect(result).toBe(0);
  });

  it("lets a listener remove itself and the ones after it", async () => {
    const result = await client.eval(({ gpu }) =>
      gpu
        .requestAdapter()
        .then((adapter) => adapter!.requestDevice())
        .then((device) => {
          const calls = { once: 0, next: 0, last: 0 };
          const next = () => {
            calls.next++;
          };
          const once = () => {
            calls.once++;
            device.removeEventListener("uncapturederror", once);
            device.removeEventListener("uncapturederror", next);
          };
          device.addEventListener("uncapturederror", once);
          device.addEventListener("uncapturederror", next);
          return new Promise<typeof calls>((resolve) => {
            const timeout = setTimeout(() => resolve(calls), 2000);
            device.addEventListener("uncapturederror", () => {
              calls.last++;
              if (calls.last === 2) {
                clearTimeout(timeout);
                device.destroy();
                resolve(calls);
                return;
              }
              // A second error, once the first one is delivered.
              device.createSampler({ maxAnisotropy: 0 });
              device.queue.submit([]);
            });
            device.createSampler({ maxAnisotropy: 0 });
            device.queue.submit([]);
          });
        }),
    );
    expect(result).toEqual({ once: 1, next: 0, last: 2 });
  });

  it("calls onuncapturederror", async () => {
    const result = await client.eval(({ gpu }) =>
      gpu
        .requestAdapter()
        .then((adapter) => adapter!.requestDevice())
        .then((device) => {
          const calls: string[] = [];
          const initial = device.onuncapturederror;
          const listener = () => calls.push("listener");
          device.onuncapturederror = () => calls.push("replaced");
          device.addEventListener("uncapturederror", listener);
          // Keeps the place of the first one, ahead of the listener.
          const handler = function (
            this: GPUDevice,
            event: GPUUncapturedErrorEvent,
          ) {
            calls.push(
              `handler ${this === device} ${event.error.message.length > 0}`,
            );
          };
          device.onuncapturederror = handler;
          const same = device.onuncapturederror === handler;
          // Not one of the listeners.
          device.removeEventListener(
            "uncapturederror",
            handler as (event: GPUUncapturedErrorEvent) => void,
          );
          const nextError = () =>
            new Promise<void>((resolve) => {
              const done = () => {
                clearTimeout(timeout);
                device.removeEventListener("uncapturederror", done);
                resolve();
              };
              const timeout = setTimeout(done, 2000);
              device.addEventListener("uncapturederror", done);
              device.createSampler({ maxAnisotropy: 0 });
              device.queue.submit([]);
            });
          return nextError()
            .then(() => {
              device.onuncapturederror = null;
              return nextError();
            })
            .then(() => {
              const cleared = device.onuncapturederror;
              device.destroy();
              return { initial, same, cleared, calls };
            });
        }),
    );
    expect(result).toEqual({
      initial: null,
      same: true,
      cleared: null,
      calls: ["handler true true", "listener", "listener"],
    });
  });
});
