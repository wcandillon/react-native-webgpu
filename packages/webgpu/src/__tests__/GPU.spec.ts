import { client } from "./setup";

describe("Adapter", () => {
  it("executes a simple function", async () => {
    const result = await client.eval(() => 1 + 1);
    expect(result).toBe(2);
  });
  it("executes a simple function from context", async () => {
    const result = await client.eval(({ a, b, c }) => a + b + c, {
      a: 1,
      b: 2,
      c: 3,
    });
    expect(result).toBe(6);
  });
  it("execute a simple async function (1)", async () => {
    const result = await client.eval(
      () =>
        new Promise<number>((resolve) => setTimeout(() => resolve(1 + 1), 100)),
    );
    expect(result).toBe(2);
  });
  it("requestAdapter (1)", async () => {
    const result = await client.eval(({ gpu }) => {
      return gpu.requestAdapter().then((adapter) => adapter != null);
    });
    expect(result).toBe(true);
  });
  it("requestAdapter (2)", async () => {
    const result = await client.eval(({ gpu }) => {
      return gpu.requestAdapter(undefined).then((adapter) => adapter != null);
    });
    expect(result).toBe(true);
  });
  it("requestAdapter (3)", async () => {
    const result = await client.eval(({ gpu }) => {
      return gpu.requestAdapter(undefined).then((adapter) => adapter != null);
    });
    expect(result).toBe(true);
  });
  it("requestAdapter (4)", async () => {
    const result = await client.eval(({ gpu }) => {
      return gpu.requestAdapter({}).then((adapter) => adapter != null);
    });
    expect(result).toBe(true);
  });
  it("requestAdapter (5)", async () => {
    const result = await client.eval(({ gpu }) => {
      return gpu
        .requestAdapter({ powerPreference: "low-power" })
        .then((adapter) => adapter != null);
    });
    expect(result).toBe(true);
  });
  // A compatibility device lacks this feature, whatever the GPU can do.
  it("requestAdapter featureLevel", async () => {
    const result = await client.eval(({ gpu }) => {
      const hasCore = (options?: GPURequestAdapterOptions) =>
        gpu.requestAdapter(options).then((adapter) =>
          adapter!.requestDevice().then((device) => {
            const core = device.features.has("core-features-and-limits");
            device.destroy();
            return core;
          }),
        );
      return Promise.all([
        hasCore(),
        hasCore({ featureLevel: "core" }),
        hasCore({ featureLevel: "compatibility" }),
      ]);
    });
    expect(result).toEqual([true, true, false]);
  });
  it("requests a core device from a compatibility adapter when supported", async () => {
    const result = await client.eval(({ gpu }) => {
      const core = "core-features-and-limits";
      return gpu
        .requestAdapter({ featureLevel: "compatibility" })
        .then((adapter) => {
          if (!adapter) {
            throw new Error("No compatibility adapter");
          }
          const supportsCore = adapter.features.has(core);
          return adapter
            .requestDevice({ requiredFeatures: supportsCore ? [core] : [] })
            .then((device) => {
              const hasCore = device.features.has(core);
              device.destroy();
              return { supportsCore, hasCore };
            });
        });
    });
    // The test harness already created a core device on this GPU.
    expect(result).toEqual({ supportsCore: true, hasCore: true });
  });
  it("requestAdapter with an unknown featureLevel", async () => {
    const result = await client.eval(({ gpu }) => {
      return gpu
        .requestAdapter({ featureLevel: "foobar" })
        .then((adapter) => adapter === null);
    });
    expect(result).toBe(true);
  });
  it("requestAdapter (6)", async () => {
    const result = await client.eval(({ gpu }) => {
      return gpu.requestAdapter().then((adapter) => {
        if (!adapter) {
          return null;
        }
        return {
          vendor: adapter.info.vendor,
          architecture: adapter.info.architecture,
          device: adapter.info.device,
          description: adapter.info.description,
        };
      });
    });
    expect(result).toBeDefined();
    expect(result!.vendor).toBeDefined();
    expect(result!.architecture).toBeDefined();
    expect(result!.device).toBeDefined();
    expect(result!.description).toBeDefined();
  });
  it("isFallback", async () => {
    const result = await client.eval(({ gpu }) => {
      return gpu.requestAdapter().then((adapter) =>
        adapter
          ? {
              isFallbackAdapter: adapter.info.isFallbackAdapter,
              architecture: adapter.info.architecture,
              description: adapter.info.description,
            }
          : null,
      );
    });
    expect(result).not.toBeNull();
    // A software rasterizer (SwiftShader on the Android emulator in CI) is the
    // one legitimate fallback adapter; every hardware adapter must report false.
    const software = /swiftshader|llvmpipe|lavapipe/i.test(
      `${result!.architecture} ${result!.description}`,
    );
    expect(result!.isFallbackAdapter).toBe(software);
  });
  it("device.adapterInfo", async () => {
    const result = await client.eval(({ gpu }) => {
      const describe = (info: GPUAdapterInfo | undefined) =>
        info === undefined
          ? null
          : {
              vendor: info.vendor,
              architecture: info.architecture,
              device: info.device,
              description: info.description,
              isFallbackAdapter: info.isFallbackAdapter,
            };
      return gpu.requestAdapter().then((adapter) => {
        if (adapter === null) {
          return null;
        }
        return adapter.requestDevice().then((device) => {
          const infos = {
            adapter: describe(adapter.info),
            device: describe(device.adapterInfo),
          };
          device.destroy();
          return infos;
        });
      });
    });
    if (result === null) {
      throw new Error("no adapter");
    }
    expect(result.device).toEqual(result.adapter);
  });
  it("features", async () => {
    const result = await client.eval(({ gpu }) => {
      return gpu
        .requestAdapter()
        .then((adapter) => Array.from(adapter!.features));
    });
    expect(result.includes("depth-clip-control")).toBe(true);
    expect(result.includes("rg11b10ufloat-renderable")).toBe(true);
    expect(result.includes("texture-compression-etc2")).toBe(true);
  });
  it("requiredLimits", async () => {
    const result = await client.eval(({ gpu }) => {
      return gpu.requestAdapter().then((adapter) =>
        adapter!
          .requestDevice({
            requiredLimits: {
              maxBufferSize: 1024 * 1024 * 4,
            },
          })
          .then((device) => !!device),
      );
    });
    expect(result).toBe(true);
  });
  it("rejects a name in requiredLimits that is not a limit", async () => {
    const result = await client.eval(({ gpu }) => {
      const request = (requiredLimits: Record<string, number | undefined>) =>
        gpu
          .requestAdapter()
          .then((adapter) => adapter!.requestDevice({ requiredLimits }))
          .then(
            (device) => {
              device.destroy();
              return "device";
            },
            (error) => String(error.message),
          );
      return Promise.all([
        request({ maxBufferSise: 1024 }),
        // Only a value that is not undefined counts.
        request({ maxBufferSise: undefined, maxBindGroups: undefined }),
      ]);
    });
    expect(result[0]).toContain("maxBufferSise");
    expect(result[1]).toBe("device");
  });
  it("accepts all the limits of the adapter in requiredLimits", async () => {
    const result = await client.eval(({ gpu }) =>
      gpu.requestAdapter().then((adapter) => {
        const requiredLimits: Record<string, number> = {};
        for (const name in adapter!.limits) {
          const value = adapter!.limits[name as keyof GPUSupportedLimits];
          if (typeof value === "number") {
            requiredLimits[name] = value;
          }
        }
        return adapter!.requestDevice({ requiredLimits }).then((device) => {
          const { maxBufferSize } = device.limits;
          device.destroy();
          return {
            count: Object.keys(requiredLimits).length,
            same: maxBufferSize === requiredLimits.maxBufferSize,
          };
        });
      }),
    );
    expect(result.count).toBeGreaterThan(30);
    expect(result.same).toBe(true);
  });
  it("request device with timestamp queries", async () => {
    const result = await client.eval(({ gpu }) => {
      return gpu.requestAdapter().then((adapter) => {
        if (adapter!.features.has("timestamp-query")) {
          return adapter!
            .requestDevice({
              requiredFeatures: ["timestamp-query"],
            })
            .then((device) => device.features.has("timestamp-query"));
        }
        return true;
      });
    });
    expect(result).toBe(true);
  });
  it("request device faulty input", async () => {
    // The faulty part is the nested requiredFeatures array; the limits only
    // need to be ones this adapter can grant, so clamp them to its own
    // (SwiftShader on the CI emulator caps compute workgroups at 256).
    const result = await client.eval(({ gpu }) => {
      return gpu.requestAdapter().then((adapter) => {
        const { limits } = adapter!;
        return adapter!
          .requestDevice({
            // eslint-disable-next-line @typescript-eslint/ban-ts-comment
            // @ts-expect-error
            requiredFeatures: [["bgra8unorm-storage"]],
            requiredLimits: {
              maxComputeWorkgroupStorageSize: Math.min(
                16352,
                limits.maxComputeWorkgroupStorageSize,
              ),
              maxComputeWorkgroupsPerDimension: Math.min(
                65535,
                limits.maxComputeWorkgroupsPerDimension,
              ),
              maxStorageBufferBindingSize: Math.min(
                268435456,
                limits.maxStorageBufferBindingSize,
              ),
              maxBufferSize: Math.min(268435456, limits.maxBufferSize),
              maxComputeWorkgroupSizeX: Math.min(
                512,
                limits.maxComputeWorkgroupSizeX,
              ),
              maxComputeInvocationsPerWorkgroup: Math.min(
                512,
                limits.maxComputeInvocationsPerWorkgroup,
              ),
            },
          })
          .then((device) => !!device);
      });
    });
    expect(result).toBe(true);
  });
  // it("request device with unknown feature", async () => {
  //   const result = await client.eval(({ adapter }) => {
  //     return adapter
  //       .requestDevice({
  //         // eslint-disable-next-line @typescript-eslint/ban-ts-comment
  //         // @ts-expect-error
  //         requiredFeatures: ["foobar"],
  //       })
  //       .catch(() => true);
  //   });
  //   expect(result).toBe(true);
  // });
  it("limits", async () => {
    const result = await client.eval(({ gpu }) => {
      return gpu.requestAdapter().then((adapter) => {
        const {
          maxTextureDimension1D,
          maxTextureDimension2D,
          maxTextureDimension3D,
          maxTextureArrayLayers,
          maxBindGroups,
          maxBindGroupsPlusVertexBuffers,
          maxBindingsPerBindGroup,
          maxDynamicUniformBuffersPerPipelineLayout,
          maxDynamicStorageBuffersPerPipelineLayout,
          maxSampledTexturesPerShaderStage,
          maxSamplersPerShaderStage,
          maxStorageBuffersPerShaderStage,
          maxStorageTexturesPerShaderStage,
          maxUniformBuffersPerShaderStage,
          maxUniformBufferBindingSize,
          maxStorageBufferBindingSize,
          minUniformBufferOffsetAlignment,
          minStorageBufferOffsetAlignment,
          maxVertexBuffers,
          maxBufferSize,
          maxVertexAttributes,
          maxVertexBufferArrayStride,
          maxInterStageShaderVariables,
          maxColorAttachments,
          maxColorAttachmentBytesPerSample,
          maxComputeWorkgroupStorageSize,
          maxComputeInvocationsPerWorkgroup,
          maxComputeWorkgroupSizeX,
          maxComputeWorkgroupSizeY,
          maxComputeWorkgroupSizeZ,
          maxComputeWorkgroupsPerDimension,
        } = adapter!.limits;
        return {
          __brand: adapter!.limits.__brand,
          maxTextureDimension1D,
          maxTextureDimension2D,
          maxTextureDimension3D,
          maxTextureArrayLayers,
          maxBindGroups,
          maxBindGroupsPlusVertexBuffers,
          maxBindingsPerBindGroup,
          maxDynamicUniformBuffersPerPipelineLayout,
          maxDynamicStorageBuffersPerPipelineLayout,
          maxSampledTexturesPerShaderStage,
          maxSamplersPerShaderStage,
          maxStorageBuffersPerShaderStage,
          maxStorageTexturesPerShaderStage,
          maxUniformBuffersPerShaderStage,
          maxUniformBufferBindingSize,
          maxStorageBufferBindingSize,
          minUniformBufferOffsetAlignment,
          minStorageBufferOffsetAlignment,
          maxVertexBuffers,
          maxBufferSize,
          maxVertexAttributes,
          maxVertexBufferArrayStride,
          maxInterStageShaderVariables,
          maxColorAttachments,
          maxColorAttachmentBytesPerSample,
          maxComputeWorkgroupStorageSize,
          maxComputeInvocationsPerWorkgroup,
          maxComputeWorkgroupSizeX,
          maxComputeWorkgroupSizeY,
          maxComputeWorkgroupSizeZ,
          maxComputeWorkgroupsPerDimension,
        };
      });
    });
    if (result.__brand) {
      expect(result.__brand).toBe("GPUSupportedLimits");
    }
    expect(result.maxBindGroups).toBeGreaterThan(0);
    expect(result.maxBindGroupsPlusVertexBuffers).toBeGreaterThan(
      result.maxBindGroups,
    );
    expect(result.maxBindingsPerBindGroup).toBeGreaterThan(0);
    expect(result.maxBufferSize).toBeGreaterThan(0);
    expect(result.maxColorAttachmentBytesPerSample).toBeGreaterThan(0);
    expect(result.maxColorAttachments).toBeGreaterThan(0);
    expect(result.maxComputeInvocationsPerWorkgroup).toBeGreaterThan(0);
    expect(result.maxComputeWorkgroupSizeX).toBeGreaterThan(0);
    expect(result.maxComputeWorkgroupSizeY).toBeGreaterThan(0);
    expect(result.maxComputeWorkgroupSizeZ).toBeGreaterThan(0);
    expect(result.maxComputeWorkgroupStorageSize).toBeGreaterThan(0);
    expect(result.maxComputeWorkgroupsPerDimension).toBeGreaterThan(0);

    // For alignment values, check if they're powers of 2
    expect(Math.log2(result.minStorageBufferOffsetAlignment) % 1).toBe(0);
    expect(Math.log2(result.minUniformBufferOffsetAlignment) % 1).toBe(0);

    // For maximum dimensions, you might want to set a reasonable lower bound
    expect(result.maxTextureDimension1D).toBeGreaterThanOrEqual(2048);
    expect(result.maxTextureDimension2D).toBeGreaterThanOrEqual(2048);
    expect(result.maxTextureDimension3D).toBeGreaterThanOrEqual(256);
  });
  it("serializes prototype getters via JSON.stringify (toJSON)", async () => {
    // Ours: the objects of a browser have no toJSON().
    if (client.OS !== "ios" && client.OS !== "android") {
      return;
    }
    const result = await client.eval(({ gpu }) => {
      return gpu.requestAdapter().then((adapter) => {
        const limits = JSON.parse(JSON.stringify(adapter!.limits));
        const adapterJson = JSON.parse(JSON.stringify(adapter!));
        return {
          limits,
          adapterKeys: Object.keys(adapterJson),
        };
      });
    });
    // Getters on the prototype must survive a JSON round-trip
    expect(result.limits.maxBindGroups).toBeGreaterThan(0);
    expect(result.limits.maxBufferSize).toBeGreaterThan(0);
    expect(result.limits.maxTextureDimension2D).toBeGreaterThanOrEqual(2048);
    // Nested NativeObjects serialize deeply (adapter.limits via adapter)
    expect(result.adapterKeys).toContain("limits");
    // Methods on the prototype must not appear in JSON output
    expect(result.adapterKeys).not.toContain("requestDevice");
  });
  it("getPreferredCanvasFormat", async () => {
    const result = await client.eval(({ gpu }) => {
      return gpu.getPreferredCanvasFormat();
    });
    expect(result).toBe(client.OS === "android" ? "rgba8unorm" : "bgra8unorm");
  });
  it("wgslLanguageFeatures", async () => {
    const result = await client.eval(({ gpu }) => {
      return Array.from(gpu.wgslLanguageFeatures);
    });
    expect(result.includes("readonly_and_readwrite_storage_textures")).toBe(
      true,
    );
    expect(result.includes("packed_4x8_integer_dot_product")).toBe(true);
    expect(result.includes("unrestricted_pointer_parameters")).toBe(true);
    expect(result.includes("pointer_composite_access")).toBe(true);
    // A feature of Dawn that the bindings have no name for.
    expect(result.includes("")).toBe(false);
  });
});
