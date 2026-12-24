import { client } from "./setup";

interface Rejection {
  rejected: boolean;
  name: string;
  reason: string;
  hasMessage: boolean;
  isError: boolean;
  isPipelineError: boolean;
}

describe("GPUPipelineError", () => {
  // Dawn's Node binding makes its errors in another realm than the one jest
  // runs the test in, where `instanceof Error` does not hold.
  const isErrorHere = () => client.OS !== "node";

  it("createRenderPipelineAsync rejects with one for an invalid descriptor", async () => {
    const result = await client.eval(({ device, shaders }) => {
      const module = device.createShaderModule({
        code: shaders.triangleVertWGSL,
      });
      return device
        .createRenderPipelineAsync({
          layout: "auto",
          // No such entry point in the module.
          vertex: { module, entryPoint: "missing" },
        })
        .then(
          (): Rejection => ({
            rejected: false,
            name: "",
            reason: "",
            hasMessage: false,
            isError: false,
            isPipelineError: false,
          }),
          (error: GPUPipelineError): Rejection => ({
            rejected: true,
            name: error.name,
            reason: error.reason,
            hasMessage: error.message.length > 0,
            isError: error instanceof Error,
            isPipelineError: error instanceof GPUPipelineError,
          }),
        );
    });
    expect(result).toEqual({
      rejected: true,
      name: "GPUPipelineError",
      reason: "validation",
      hasMessage: true,
      isError: isErrorHere(),
      isPipelineError: true,
    });
  });

  it("createComputePipelineAsync rejects with one for an invalid descriptor", async () => {
    const result = await client.eval(({ device }) => {
      const module = device.createShaderModule({
        code: "@compute @workgroup_size(1) fn main() {}",
      });
      return device
        .createComputePipelineAsync({
          layout: "auto",
          compute: { module, entryPoint: "missing" },
        })
        .then(
          (): Rejection => ({
            rejected: false,
            name: "",
            reason: "",
            hasMessage: false,
            isError: false,
            isPipelineError: false,
          }),
          (error: GPUPipelineError): Rejection => ({
            rejected: true,
            name: error.name,
            reason: error.reason,
            hasMessage: error.message.length > 0,
            isError: error instanceof Error,
            isPipelineError: error instanceof GPUPipelineError,
          }),
        );
    });
    expect(result).toEqual({
      rejected: true,
      name: "GPUPipelineError",
      reason: "validation",
      hasMessage: true,
      isError: isErrorHere(),
      isPipelineError: true,
    });
  });

  it("does not report the rejection as an uncaptured error", async () => {
    const result = await client.eval(({ gpu }) =>
      gpu
        .requestAdapter()
        .then((adapter) => adapter!.requestDevice())
        .then((device) => {
          let uncaptured = 0;
          device.addEventListener("uncapturederror", () => {
            uncaptured++;
          });
          const module = device.createShaderModule({
            code: "@compute @workgroup_size(1) fn main() {}",
          });
          return device
            .createComputePipelineAsync({
              layout: "auto",
              compute: { module, entryPoint: "missing" },
            })
            .then(
              () => false,
              () => true,
            )
            .then((rejected) =>
              device.queue.onSubmittedWorkDone().then(() => {
                device.destroy();
                return { rejected, uncaptured };
              }),
            );
        }),
    );
    expect(result).toEqual({ rejected: true, uncaptured: 0 });
  });

  it("can be constructed", async () => {
    const result = await client.eval(() => {
      const error = new GPUPipelineError("out of luck", { reason: "internal" });
      let refused = false;
      try {
        new GPUPipelineError("no reason", {} as GPUPipelineErrorInit);
      } catch (e) {
        refused = (e as Error).name === "TypeError";
      }
      return {
        name: error.name,
        reason: error.reason,
        message: error.message,
        isError: error instanceof Error,
        isPipelineError: error instanceof GPUPipelineError,
        refused,
      };
    });
    expect(result).toEqual({
      name: "GPUPipelineError",
      reason: "internal",
      message: "out of luck",
      isError: isErrorHere(),
      isPipelineError: true,
      refused: true,
    });
  });
});
