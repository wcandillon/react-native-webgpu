import { client } from "./setup";

describe("GPUCompilationInfo", () => {
  it("counts positions in UTF-16 code units", async () => {
    // 2, 3 and 4 bytes a character in UTF-8, and two code units for the last.
    const line = "/* é日😀 */ fn f() { let x: i32 = 1.5; }";
    const code = `// é日😀\n${line}`;
    const result = await client.eval(
      ({ device, code: source }) => {
        device.pushErrorScope("validation");
        const module = device.createShaderModule({ code: source });
        return module.getCompilationInfo().then((info) =>
          device.popErrorScope().then(() =>
            info.messages.map((message) => ({
              lineNum: message.lineNum,
              linePos: message.linePos,
              offset: message.offset,
              length: message.length,
              type: message.type,
            })),
          ),
        );
      },
      { code },
    );
    expect(result[0]).toEqual({
      type: "error",
      lineNum: 2,
      // From 1, unlike the offset.
      linePos: line.indexOf("1.5") + 1,
      offset: code.indexOf("1.5"),
      length: 3,
    });
  });

  it("reports a null character in the code", async () => {
    const result = await client.eval(({ device }) => {
      device.pushErrorScope("validation");
      const code = "fn f() {}\0";
      const labels = [
        device.createShaderModule({ code }).label,
        device.createShaderModule({ code, label: "named" }).label,
      ];
      return device
        .popErrorScope()
        .then((error) => ({ labels, hasError: error !== null }));
    });
    expect(result).toEqual({ labels: ["", "named"], hasError: true });
  });
});
