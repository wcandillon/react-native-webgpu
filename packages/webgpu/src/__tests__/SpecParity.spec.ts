import fs from "fs";
import path from "path";

import ts from "typescript";

// Diffs what the C++ bindings expose against @webgpu/types, which is generated
// from the spec, and against the installed Dawn headers. Everything here reads
// sources: a member the bindings do not know about is otherwise silent, as the
// types let the app use it and the native side ignores it (a missing usage
// flag is `undefined`, which an `|` turns into 0).
//
// When a test fails after an upgrade of @webgpu/types or Dawn, implement the
// member, or list it below with the reason it is not supported.

// Members of the interfaces, by "Interface.member".
const UNSUPPORTED_MEMBERS: Record<string, string> = {};

// Members of the dictionaries, by "Dictionary.member".
const UNSUPPORTED_KEYS: Record<string, string> = {
  "GPURequestAdapterOptions.xrCompatible": "there is no WebXR in React Native",
};

// Required members that are not checked with getRequiredProperty().
const UNCHECKED_KEYS: Record<string, string> = {
  "GPUCopyExternalImageSourceInfo.source": "has checks of its own",
  "GPUExternalTextureDescriptor.source": "has checks of its own",
  "GPUUncapturedErrorEventInit.error": "never read from JS",
};

// Enum values the native side does not compare with.
const DEFAULT_VALUES = [
  "GPUAutoLayoutMode auto", // any layout that is not a GPUPipelineLayout
  "GPUCanvasAlphaMode opaque", // any alphaMode that is not "premultiplied"
];

// Dictionaries without a header of their own: read by the converter of another
// type, or not an input of the native side.
const WITHOUT_HEADER = [
  "GPUCanvasConfigurationOut",
  "GPUCanvasToneMapping", // GPUCanvasConfiguration.h
  "GPUColorDict", // GPUColor.h
  "GPUExtent3DDict", // GPUExtent3D.h
  "GPUExtent3DDictStrict",
  "GPUOrigin2DDict", // GPUOrigin2D.h
  "GPUOrigin2DDictStrict",
  "GPUOrigin3DDict", // GPUOrigin3D.h
  "GPUPipelineErrorInit", // GPUPipelineError.h
  "GPURenderPassLayout", // GPURenderBundleEncoderDescriptor.h
];

const cppDir = path.resolve(__dirname, "..", "..", "cpp");
const apiDir = path.join(cppDir, "rnwgpu", "api");
const read = (...segments: string[]) =>
  fs.readFileSync(path.join(...segments), "utf-8");
const readIfExists = (file: string) =>
  fs.existsSync(file) ? fs.readFileSync(file, "utf-8") : "";
const matches = (source: string, regex: RegExp) =>
  Array.from(source.matchAll(regex)).map((match) => match[1]);

const typesFile = path.join(
  path.dirname(require.resolve("@webgpu/types/package.json")),
  "dist",
  "index.d.ts",
);
const program = ts.createProgram([typesFile], {
  lib: ["lib.esnext.d.ts", "lib.dom.d.ts"],
  types: [],
});
const checker = program.getTypeChecker();
const typesSource = program.getSourceFile(typesFile)!;

const interfaces = new Map<string, ts.InterfaceDeclaration>();
// The interfaces with a constructor object, as opposed to the dictionaries.
const classes = new Set<string>();
const unions = new Map<string, string[]>();
typesSource.forEachChild((node) => {
  if (ts.isInterfaceDeclaration(node)) {
    interfaces.set(node.name.text, node);
  } else if (ts.isVariableStatement(node)) {
    node.declarationList.declarations.forEach((declaration) =>
      classes.add(declaration.name.getText(typesSource)),
    );
  } else if (ts.isTypeAliasDeclaration(node)) {
    const type = checker.getTypeAtLocation(node);
    const members = type.isUnion() ? type.types : [type];
    if (members.every((member) => member.isStringLiteral())) {
      unions.set(
        node.name.text,
        members.map((member) => (member as ts.StringLiteralType).value),
      );
    }
  }
});

// The members the WebGPU types declare, inherited ones included, but not those
// of Error, EventTarget or lib.dom.
const propertiesOf = (name: string) =>
  checker
    .getTypeAtLocation(interfaces.get(name)!)
    .getProperties()
    .filter((property) =>
      property.declarations?.some(
        (declaration) => declaration.getSourceFile() === typesSource,
      ),
    )
    .filter((property) => !property.name.startsWith("__"));

const membersOf = (name: string) =>
  propertiesOf(name).map((property) => property.name);

const requiredMembersOf = (name: string) =>
  propertiesOf(name)
    .filter((property) => !(property.flags & ts.SymbolFlags.Optional))
    .map((property) => property.name);

const FLAGS = [
  "GPUBufferUsage",
  "GPUColorWrite",
  "GPUMapMode",
  "GPUShaderStage",
  "GPUTextureUsage",
];

// The dictionaries whose C++ struct kept the name the spec had before.
const RENAMED: Record<string, string> = {
  GPUTexelCopyBufferInfo: "GPUImageCopyBuffer",
  GPUTexelCopyBufferLayout: "GPUImageDataLayout",
  GPUTexelCopyTextureInfo: "GPUImageCopyTexture",
  GPUCopyExternalImageSourceInfo: "GPUImageCopyExternalImage",
  GPUCopyExternalImageDestInfo: "GPUImageCopyTextureTagged",
};

const missingMembers = (
  names: string[],
  known: (name: string) => string[] | null,
  unsupported: Record<string, string>,
) =>
  names.flatMap((name) => {
    const members = known(name);
    return members === null
      ? []
      : membersOf(name)
          .filter((member) => !members.includes(member))
          .map((member) => `${name}.${member}`)
          .filter((member) => !(member in unsupported));
  });

const installedMembers = (name: string) => {
  // The messages are plain objects, built with the info that lists them.
  const file = name === "GPUCompilationMessage" ? "GPUCompilationInfo" : name;
  const source =
    readIfExists(path.join(apiDir, `${file}.h`)) +
    readIfExists(path.join(apiDir, `${file}.cpp`));
  // Any quoted name, not only the installMethod() and installGetter() ones:
  // GPUDevice.lost, or the members of the plain objects, are set by hand.
  return source === "" ? null : matches(source, /"(\w+)"/g);
};

const readKeys = (name: string) => {
  const source = readIfExists(
    path.join(apiDir, "descriptors", `${RENAMED[name] ?? name}.h`),
  );
  return source === ""
    ? null
    : [
        ...matches(source, /[gs]etProperty\(\s*runtime,\s*"(\w+)"/g),
        ...matches(source, REQUIRED_READ),
      ];
};

// getRequiredProperty(runtime, value, "Dictionary", "member")
const REQUIRED_READ = /getRequiredProperty\([^"]*"\w+",\s*"(\w+)"/g;

const readRequiredKeys = (name: string) => {
  const source = readIfExists(
    path.join(apiDir, "descriptors", `${RENAMED[name] ?? name}.h`),
  );
  return source === "" ? null : matches(source, REQUIRED_READ);
};

describe("Spec parity", () => {
  const classNames = Array.from(classes).filter(
    (name) => interfaces.has(name) && !FLAGS.includes(name),
  );
  const dictionaryNames = Array.from(interfaces.keys()).filter(
    (name) =>
      name.startsWith("GPU") &&
      !classes.has(name) &&
      // The parts that the other interfaces and dictionaries inherit.
      !/(Mixin|Base)$/.test(name),
  );

  it("installs every flag", () => {
    const missing = FLAGS.flatMap((name) => {
      const flags = matches(
        read(apiDir, "descriptors", `${name}.h`),
        /setProperty\(\s*runtime,\s*"(\w+)"/g,
      );
      return membersOf(name)
        .filter((flag) => !flags.includes(flag))
        .map((flag) => `${name}.${flag}`);
    });
    expect(missing).toEqual([]);
  });

  it("installs every member of the interfaces", () => {
    expect(classNames).toContain("GPURenderPassEncoder");
    expect(
      missingMembers(classNames, installedMembers, UNSUPPORTED_MEMBERS),
    ).toEqual([]);
  });

  it("reads every member of the dictionaries", () => {
    expect(dictionaryNames).toContain("GPUTextureViewDescriptor");
    expect(missingMembers(dictionaryNames, readKeys, UNSUPPORTED_KEYS)).toEqual(
      [],
    );
  });

  it("rejects a dictionary without a required member", () => {
    const unchecked = dictionaryNames.flatMap((name) => {
      const checked = readRequiredKeys(name);
      return checked === null
        ? []
        : requiredMembersOf(name)
            .filter((member) => !checked.includes(member))
            .map((member) => `${name}.${member}`)
            .filter((member) => !(member in UNCHECKED_KEYS));
    });
    expect(unchecked).toEqual([]);
  });

  it("accepts every limit in requiredLimits", () => {
    const keys = matches(read(apiDir, "Convertors.h"), /key == "(\w+)"/g);
    expect(
      membersOf("GPUSupportedLimits").filter((limit) => !keys.includes(limit)),
    ).toEqual([]);
  });

  it("converts every enum value", () => {
    const descriptors = path.join(apiDir, "descriptors");
    const source =
      fs
        .readdirSync(descriptors)
        .map((file) => read(descriptors, file))
        .join("\n") + read(apiDir, "GPUFeatures.h");
    const missing = Array.from(unions).flatMap(([name, values]) =>
      values
        .filter((value) => !source.includes(`"${value}"`))
        .map((value) => `${name} ${value}`)
        .filter((value) => !DEFAULT_VALUES.includes(value)),
    );
    expect(missing).toEqual([]);
  });

  it("names every WGSL language feature of Dawn", () => {
    const header = read(cppDir, "dawn", "include", "dawn", "webgpu_cpp.h");
    const [, body] =
      /enum class WGSLLanguageFeatureName[^{]*\{([\s\S]*?)\n\};/.exec(header)!;
    const known = matches(read(apiDir, "WGSLLanguageFeatures.h"), /V\((\w+),/g);
    expect(known.length).toBeGreaterThan(0);
    expect(
      matches(body, /^\s*(\w+)\s*=/gm).filter((name) => !known.includes(name)),
    ).toEqual([]);
  });

  it("knows every interface and dictionary", () => {
    expect(classNames.filter((n) => installedMembers(n) === null)).toEqual([]);
    expect(
      dictionaryNames.filter(
        (n) => readKeys(n) === null && !WITHOUT_HEADER.includes(n),
      ),
    ).toEqual([]);
  });

  it("lists no unsupported member that is supported or gone", () => {
    const stale = [
      ...Object.keys(UNSUPPORTED_MEMBERS).map(
        (key) => [key, installedMembers] as const,
      ),
      ...Object.keys(UNSUPPORTED_KEYS).map((key) => [key, readKeys] as const),
    ]
      .filter(([key, known]) => {
        const [name, member] = key.split(".");
        return (
          !interfaces.has(name) ||
          !membersOf(name).includes(member) ||
          known(name)?.includes(member)
        );
      })
      .map(([key]) => key);
    expect(stale).toEqual([]);
  });
});
