import fs from "fs";
import path from "path";

import ts from "typescript";

import { readIDL } from "./components/webIDL";
import type { IntegerType, Operation } from "./components/webIDL";

// Diffs what the C++ bindings expose against @webgpu/types, which is generated
// from the spec, and against the installed Dawn headers. Everything here reads
// sources: a member the bindings do not know about is otherwise silent, as the
// types let the app use it and the native side ignores it (a missing usage
// flag is `undefined`, which an `|` turns into 0).
//
// When a test fails after an upgrade of @webgpu/types or Dawn, implement the
// member, or list it below with the reason it is not supported.
//
// The types leave out what TypeScript has no word for: the kinds of integers,
// the defaults, the overloads. The second half reads those in the WebIDL of the
// spec, at the revision our Dawn uses (`yarn update-idl`). With WEBGPU_IDL it
// reads that file instead, which is how spec-drift.yml looks at the current
// spec every week.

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

// What the current spec has and the one of our Dawn does not, and that waits
// for a new Dawn: "Interface.member", "Dictionary.member", "Enum value" or a
// name of the spec. Only the weekly run reads it.
const POSTPONED: Record<string, string> = {};

// Arguments that differ from the IDL, by "Interface.method argument".
const ARGUMENTS: Record<string, string> = {
  "GPUComputePipeline.getBindGroupLayout index":
    "a TypeError for the indices that wrap in a browser",
  "GPURenderPipeline.getBindGroupLayout index":
    "a TypeError for the indices that wrap in a browser",
};

// Where a default is applied, when it is not in Convertors.h, the struct of the
// dictionary or the one of Dawn.
const DEFAULTS_IN: Record<string, string> = {
  GPUCopyExternalImageDestInfo: "GPUQueue.cpp",
  GPUCopyExternalImageSourceInfo: "GPUQueue.cpp",
  GPURequestAdapterOptions: "GPU.cpp",
};

// Defaults that no `member = value` spells, by "Dictionary.member".
const DEFAULTS: Record<string, string> = {
  "GPUCanvasToneMapping.mode": "toneMappingMode in GPUCanvasConfiguration.h",
  "GPUCopyExternalImageDestInfo.colorSpace":
    "not supported: the pixels are copied as they are",
  "GPUExternalTextureDescriptor.colorSpace":
    "anything but display-p3 is srgb in NativeFrameImport.cpp",
  "GPUTextureViewDescriptor.swizzle": "nothing is chained for rgba",
};

// The struct of Dawn, when it is not the name without "GPU".
const DAWN_STRUCTS: Record<string, string> = {
  GPUBufferBinding: "BindGroupEntry",
  GPUCanvasConfiguration: "SurfaceConfiguration",
  GPUComputePassTimestampWrites: "PassTimestampWrites",
  GPURenderPassDescriptor: "RenderPassMaxDrawCount",
  GPURenderPassTimestampWrites: "PassTimestampWrites",
  GPUTexelCopyBufferInfo: "TexelCopyBufferLayout",
  GPURenderPassLayout: "RenderBundleEncoderDescriptor",
};

// Enum values the native side does not compare with.
const DEFAULT_VALUES = [
  "GPUAutoLayoutMode auto", // any layout that is not a GPUPipelineLayout
  "GPUCanvasAlphaMode opaque", // any alphaMode that is not "premultiplied"
];

// Types without a header of their own: read by the converter of another type, or
// not an input of the native side.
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
  "GPUSupportedFeatures", // a Set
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
  declared: (name: string) => string[] = membersOf,
) =>
  names.flatMap((name) => {
    const members = known(name);
    return members === null
      ? []
      : declared(name)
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

const installedFlags = (name: string) =>
  matches(
    readIfExists(path.join(apiDir, "descriptors", `${name}.h`)),
    /setProperty\(\s*runtime,\s*"(\w+)"/g,
  );

const requestedLimits = () =>
  matches(read(apiDir, "Convertors.h"), /key == "(\w+)"/g);

const missingEnumValues = (enums: Map<string, string[]>) => {
  const descriptors = path.join(apiDir, "descriptors");
  const source =
    fs
      .readdirSync(descriptors)
      .map((file) => read(descriptors, file))
      .join("\n") + read(apiDir, "GPUFeatures.h");
  return Array.from(enums).flatMap(([name, values]) =>
    values
      .filter((value) => !source.includes(`"${value}"`))
      .map((value) => `${name} ${value}`)
      .filter((value) => !DEFAULT_VALUES.includes(value)),
  );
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
    expect(missingMembers(FLAGS, installedFlags, {})).toEqual([]);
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
    expect(
      missingMembers(
        dictionaryNames,
        readRequiredKeys,
        UNCHECKED_KEYS,
        requiredMembersOf,
      ),
    ).toEqual([]);
  });

  it("accepts every limit in requiredLimits", () => {
    expect(missingMembers(["GPUSupportedLimits"], requestedLimits, {})).toEqual(
      [],
    );
  });

  it("converts every enum value", () => {
    expect(missingEnumValues(unions)).toEqual([]);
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

const latestIDL = process.env.WEBGPU_IDL;
const idlFile = latestIDL ?? path.join(__dirname, "assets", "webgpu.idl");
const idl = readIDL(idlFile);
const postponed = latestIDL ? POSTPONED : {};

// The parameters of a C++ function, split at the commas that are not within a
// template.
const parametersOf = (list: string) => {
  const parameters: { type: string; name: string }[] = [];
  let depth = 0;
  let current = "";
  for (const character of `${list},`) {
    if (character === "<") {
      depth += 1;
    } else if (character === ">") {
      depth -= 1;
    }
    if (character === "," && depth === 0) {
      const match = /^(.*?)(\w+)$/.exec(current.replace(/\s+/g, " ").trim());
      if (match && !match[1].startsWith("jsi::Runtime")) {
        parameters.push({ type: match[1].trim(), name: match[2] });
      }
      current = "";
    } else {
      current += character;
    }
  }
  return parameters;
};

// The parameters of the C++ method behind Interface.operation, as declared and
// as named in the definition, whose body comes along.
const readMethod = (name: string, operation: string) => {
  const header = readIfExists(path.join(apiDir, `${name}.h`));
  const [method] = matches(
    header,
    new RegExp(
      `installMethod(?:WithRuntime)?\\([^"]*"${operation}",\\s*&${name}::(\\w+)`,
      "g",
    ),
  );
  const declaration = new RegExp(`[\\s>]${method}\\(([^()]*)\\)\\s*[;{]`).exec(
    header,
  );
  if (!method || !declaration) {
    return null;
  }
  const definition = new RegExp(
    `${name}::${method}\\(([^()]*)\\)\\s*(\\{[\\s\\S]*?\\n\\})`,
  ).exec(readIfExists(path.join(apiDir, `${name}.cpp`)));
  return {
    parameters: parametersOf(declaration[1]),
    names: parametersOf(definition?.[1] ?? "").map(
      (parameter) => parameter.name,
    ),
    body: definition?.[2] ?? "",
  };
};

// What all the overloads agree on for the argument at an index.
const argumentAt = ({ overloads }: Operation, index: number) => {
  const present = overloads.flatMap((overload) => overload[index] ?? []);
  const [first] = present;
  const same = present.every(
    (argument) =>
      !argument.isSequence &&
      JSON.stringify(argument.integer) === JSON.stringify(first.integer),
  );
  return {
    name: first.name,
    optional:
      present.length < overloads.length ||
      present.some((argument) => !argument.required),
    // Unknown for an argument that is not the same in every overload: the C++
    // type is one of ours, with a converter that has tests of its own.
    integer: same ? first.integer : undefined,
    default: first.default,
  };
};

const integerTypes = ({ bits, signed }: IntegerType) => {
  const type = `${signed ? "" : "u"}int${bits}_t`;
  return type === "uint64_t" ? [type, "size_t"] : [type];
};

const operations = idl.interfaces
  .flatMap((name) =>
    idl.operationsOf(name).map((operation) => ({
      name: `${name}.${operation.name}`,
      operation,
      method: readMethod(name, operation.name)!,
    })),
  )
  .filter(({ name }) => !(name in { ...UNSUPPORTED_MEMBERS, ...postponed }));
const readable = operations.filter(({ method }) => method !== null);

const dawnHeader = read(cppDir, "dawn", "include", "dawn", "webgpu_cpp.h");

// The value of a member that the app leaves out, in the words of the IDL.
const defaultOf = (dictionary: string, member: string) => {
  const local = RENAMED[dictionary] ?? dictionary;
  const file = DEFAULTS_IN[dictionary];
  const applied = file
    ? new RegExp(`(?:\\.|->)${member}\\.value_or\\(([^)]*)\\)`).exec(
        read(apiDir, file),
      )
    : null;
  const conversion = new RegExp(
    `const ${local} &in\\) \\{[\\s\\S]*?\\n  \\}`,
  ).exec(read(apiDir, "Convertors.h"))?.[0];
  const converted = new RegExp(`out\\.${member} = (wgpu::[\\w:]+);`).exec(
    conversion ?? "",
  );
  const struct = (source: string, name: string) =>
    new RegExp(`\\s${member} = ([^;]+);`).exec(
      new RegExp(`struct ${name}\\b[^{;]*\\{[\\s\\S]*?\\n\\};`).exec(
        source,
      )?.[0] ?? "",
    );
  const own = struct(
    readIfExists(path.join(apiDir, "descriptors", `${local}.h`)) +
      readIfExists(path.join(apiDir, `${local.replace("Dict", "")}.h`)),
    local.replace("Dict", ""),
  );
  const dawnName = DAWN_STRUCTS[dictionary] ?? dictionary.replace(/^GPU/, "");
  return (applied ?? converted ?? own ?? struct(dawnHeader, dawnName))?.[1];
};

// "clamp-to-edge" and AddressMode::ClampToEdge, "2d" and e2D, 0xF and All, 32
// and 32.f.
const DAWN_CONSTANTS: Record<string, string> = {
  "ColorWriteMask::All": "0xF",
  "TextureUsage::None": "0",
  "TextureUsage::RenderAttachment": "0x10",
};
const normalize = (value: string) => {
  const text = (DAWN_CONSTANTS[value.replace("wgpu::", "")] ?? value).replace(
    /^.*::e?/,
    "",
  );
  const number = Number(text.replace(/\.f$|f$(?<!0x\w*)/, ""));
  return Number.isNaN(number)
    ? text.toLowerCase().replace(/[^a-z0-9]/g, "")
    : String(number);
};

describe("Spec parity (WebIDL)", () => {
  const known = (name: string) => !(name in postponed);
  const dictionaries = idl.dictionaries.filter(
    (name) => !name.endsWith("Base"),
  );
  const missing = (
    names: string[],
    installed: (name: string) => string[] | null,
    unsupported: Record<string, string>,
    declared: (name: string) => string[],
  ) =>
    missingMembers(
      names,
      installed,
      { ...unsupported, ...postponed },
      declared,
    );

  (latestIDL ? it.skip : it)("has the IDL of the Dawn in use", () => {
    const binaries = JSON.parse(read(cppDir, "..", "binaries.json"));
    // On a failure: yarn update-idl
    expect(matches(read(idlFile), /^\/\/ Dawn: (\w+)$/gm)).toEqual([
      binaries.dawn.commit,
    ]);
  });

  it("knows every interface and dictionary", () => {
    const unknown = [
      ...idl.interfaces.filter((name) => installedMembers(name) === null),
      ...dictionaries.filter((name) => readKeys(name) === null),
      ...Array.from(idl.namespaces.keys()).filter((n) => !FLAGS.includes(n)),
    ];
    expect(
      unknown.filter((name) => known(name) && !WITHOUT_HEADER.includes(name)),
    ).toEqual([]);
  });

  it("has every member", () => {
    const keysOf = (name: string) =>
      idl.dictionary(name).map((member) => member.name);
    const requiredKeysOf = (name: string) =>
      idl
        .dictionary(name)
        .filter((member) => member.required)
        .map((member) => member.name);
    expect(idl.membersOf("GPURenderPassEncoder")).toContain("setBindGroup");
    expect(keysOf("GPUTextureViewDescriptor")).toContain("label");
    expect([
      ...missing(
        idl.interfaces,
        installedMembers,
        UNSUPPORTED_MEMBERS,
        idl.membersOf,
      ),
      ...missing(dictionaries, readKeys, UNSUPPORTED_KEYS, keysOf),
      ...missing(
        dictionaries,
        readRequiredKeys,
        UNCHECKED_KEYS,
        requiredKeysOf,
      ),
      ...missing(["GPUSupportedLimits"], requestedLimits, {}, idl.membersOf),
      ...missing(FLAGS, installedFlags, {}, (name) =>
        idl.namespaces.get(name)!,
      ),
      ...missingEnumValues(idl.enums).filter(known),
    ]).toEqual([]);
  });

  it("takes the arguments of every method", () => {
    expect(readable.length).toBeGreaterThan(60);
    const unreadable = operations
      .filter((operation) => !readable.includes(operation))
      .map(({ name }) => `${name}: no such method`);
    const wrong = readable.flatMap(({ name, operation, method }) => {
      const count = Math.max(
        ...operation.overloads.map(({ length }) => length),
      );
      const { parameters } = method;
      return parameters.length !== count
        ? [`${name}: ${parameters.length} arguments instead of ${count}`]
        : parameters
            .map(({ type }, index) => {
              const argument = argumentAt(operation, index);
              const { integer } = argument;
              const [, inner] = /^std::optional<(.*)>$/.exec(type) ?? [];
              const expected =
                (inner !== undefined) === argument.optional &&
                (!integer ||
                  (integer.conversion === "EnforceRange" &&
                    integerTypes(integer).includes(inner ?? type)));
              return expected
                ? undefined
                : {
                    key: `${name} ${argument.name}`,
                    text: `${type} for ${
                      argument.optional ? "an optional" : "a"
                    } ${
                      integer
                        ? `[${integer.conversion}] ${integerTypes(integer)[0]}`
                        : "value"
                    }`,
                  };
            })
            .flatMap((error) =>
              error && !(error.key in { ...ARGUMENTS, ...postponed })
                ? [`${error.key}: ${error.text}`]
                : [],
            );
    });
    expect([...unreadable, ...wrong]).toEqual([]);
  });

  it("lists no exception that is gone", () => {
    const declared = new Set([
      ...idl.interfaces,
      ...dictionaries,
      ...idl.namespaces.keys(),
      ...operations.flatMap(({ name, operation }) =>
        operation.overloads
          .flat()
          .map((argument) => `${name} ${argument.name}`),
      ),
      ...idl.interfaces.flatMap((name) =>
        idl.membersOf(name).map((member) => `${name}.${member}`),
      ),
      ...dictionaries.flatMap((name) =>
        idl.dictionary(name).map((member) => `${name}.${member.name}`),
      ),
      ...Array.from(idl.enums).flatMap(([name, values]) =>
        values.map((value) => `${name} ${value}`),
      ),
    ]);
    // The other lists are about the spec of our Dawn.
    const exceptions = latestIDL ? POSTPONED : { ...ARGUMENTS, ...DEFAULTS };
    expect(
      Object.keys(exceptions).filter((name) => !declared.has(name)),
    ).toEqual([]);
  });

  it("applies the defaults of the arguments", () => {
    const checked = readable.flatMap(({ name, operation, method }) =>
      method.names.flatMap((parameter, index) => {
        const {
          name: argument,
          default: value,
          integer,
        } = argumentAt(operation, index);
        return integer && value !== undefined
          ? [
              {
                key: `${name} ${argument}`,
                value,
                applied: matches(
                  // setImmediates() is a template that the encoders share.
                  method.body + read(apiDir, "Immediates.h"),
                  new RegExp(`\\b${parameter}\\.value_or\\((\\w+)\\)`, "g"),
                ),
              },
            ]
          : [];
      }),
    );
    expect(checked.length).toBeGreaterThan(20);
    expect(
      checked
        .filter(
          ({ key, value, applied }) =>
            !(key in postponed) &&
            (applied.length === 0 || applied.some((other) => other !== value)),
        )
        .map(({ key, value, applied }) => `${key}: ${applied} for ${value}`),
    ).toEqual([]);
  });

  it("applies the defaults of the dictionaries", () => {
    const checked = dictionaries.flatMap((name) =>
      idl.dictionary(name).flatMap((member) => {
        const key = `${name}.${member.name}`;
        // An empty dictionary, sequence or label is what a member that is left
        // out amounts to.
        return member.default === undefined ||
          ["", "{}", "[]"].includes(member.default) ||
          key in { ...UNSUPPORTED_KEYS, ...DEFAULTS, ...postponed }
          ? []
          : [
              {
                key,
                value: member.default,
                applied: defaultOf(name, member.name),
              },
            ];
      }),
    );
    expect(checked.length).toBeGreaterThan(60);
    expect(
      checked
        .filter(
          ({ value, applied }) =>
            applied === undefined ||
            // Dawn's word for the default of the spec.
            (!applied.endsWith("::Undefined") &&
              normalize(applied) !== normalize(value)),
        )
        .map(({ key, value, applied }) => `${key}: ${applied} for ${value}`),
    ).toEqual([]);
  });
});
