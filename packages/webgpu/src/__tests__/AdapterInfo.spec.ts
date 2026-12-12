import { client } from "./setup";

describe("GPUAdapterInfo", () => {
  it("has the members of the spec", async () => {
    const result = await client.eval(({ gpu }) =>
      gpu.requestAdapter().then((adapter) => {
        const { info } = adapter!;
        return {
          vendor: typeof info.vendor,
          architecture: typeof info.architecture,
          device: typeof info.device,
          description: typeof info.description,
          isFallbackAdapter: typeof info.isFallbackAdapter,
          subgroupMinSize: info.subgroupMinSize ?? null,
          subgroupMaxSize: info.subgroupMaxSize ?? null,
        };
      }),
    );
    expect(result.vendor).toBe("string");
    expect(result.architecture).toBe("string");
    expect(result.device).toBe("string");
    expect(result.description).toBe("string");
    expect(result.isFallbackAdapter).toBe("boolean");
    // Subgroup sizes are recent in the spec: the reference browser may not
    // have them yet.
    if (client.OS === "ios" || client.OS === "android") {
      expect(typeof result.subgroupMinSize).toBe("number");
      expect(typeof result.subgroupMaxSize).toBe("number");
      expect(result.subgroupMaxSize).toBeGreaterThanOrEqual(
        result.subgroupMinSize!,
      );
    }
  });

  // What Chromium only exposes under its "WebGPU Developer Features" flag.
  it("tells the backend, the adapter type, the driver and the memory heaps", async () => {
    if (client.OS !== "ios" && client.OS !== "android") {
      return;
    }
    const result = await client.eval(({ gpu }) =>
      gpu.requestAdapter().then((adapter) => {
        const { info } = adapter!;
        return {
          backend: info.backend,
          type: info.type,
          isFallbackAdapter: info.isFallbackAdapter,
          vkDriverVersion: info.vkDriverVersion,
          memoryHeaps: info.memoryHeaps!.map((heap) => ({
            size: heap.size,
            properties: heap.properties,
          })),
          newArrayOnEachRead: info.memoryHeaps !== info.memoryHeaps,
        };
      }),
    );
    expect(result.backend).toBe(client.OS === "ios" ? "metal" : "vulkan");
    expect(["discrete GPU", "integrated GPU", "CPU", "unknown"]).toContain(
      result.type,
    );
    expect(result.type === "CPU").toBe(result.isFallbackAdapter);
    if (client.OS === "android") {
      expect(typeof result.vkDriverVersion).toBe("number");
      expect(result.memoryHeaps.length).toBeGreaterThan(0);
    } else {
      expect(result.vkDriverVersion).toBeNull();
    }
    for (const heap of result.memoryHeaps) {
      expect(heap.size).toBeGreaterThan(0);
      expect(Number.isInteger(heap.properties)).toBe(true);
    }
    expect(result.newArrayOnEachRead).toBe(true);
  });

  it("is the same on the device as on its adapter", async () => {
    if (client.OS !== "ios" && client.OS !== "android") {
      return;
    }
    const result = await client.eval(({ gpu }) =>
      gpu.requestAdapter().then((adapter) =>
        adapter!.requestDevice().then((device) => {
          const describe = (info: GPUAdapterInfo) => ({
            vendor: info.vendor,
            architecture: info.architecture,
            device: info.device,
            description: info.description,
            isFallbackAdapter: info.isFallbackAdapter,
            subgroupMinSize: info.subgroupMinSize,
            subgroupMaxSize: info.subgroupMaxSize,
            backend: info.backend,
            type: info.type,
            vkDriverVersion: info.vkDriverVersion,
            memoryHeaps: info.memoryHeaps!.map((heap) => ({
              size: heap.size,
              properties: heap.properties,
            })),
          });
          const fromAdapter = describe(adapter!.info);
          const fromDevice = describe(device.adapterInfo);
          device.destroy();
          // A destroyed device still tells.
          const afterDestroy = describe(device.adapterInfo);
          return { fromAdapter, fromDevice, afterDestroy };
        }),
      ),
    );
    expect(result.fromDevice).toEqual(result.fromAdapter);
    expect(result.afterDestroy).toEqual(result.fromAdapter);
  });
});
