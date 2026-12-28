#!/usr/bin/env node

// Copies the WebGPU IDL that Dawn uses into src/__tests__/assets/webgpu.idl,
// where SpecParity.spec.ts compares the bindings with it. Run it after moving
// to another Dawn: the spec revision is the one that Dawn's DEPS pins for its
// own Node bindings.
//
// `yarn update-idl --latest <file>` writes the IDL of the current spec to
// <file> instead (see .github/workflows/spec-drift.yml).

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

const get = async (url) => {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`${url}: ${response.status} ${response.statusText}`);
  }
  return response.text();
};

const write = (file, idl, header) => {
  // Anything else than the IDL would pass for a spec without members.
  if (!idl.includes("interface GPUDevice")) {
    throw new Error("This is not the WebGPU IDL.");
  }
  writeFileSync(file, `${header}\n\n${idl}`);
  console.log(`Wrote ${file}`);
};

const [flag, output] = process.argv.slice(2);
if (flag === "--latest" && output) {
  const url = "https://gpuweb.github.io/gpuweb/webgpu.idl";
  write(output, await get(url), `// ${url}`);
} else if (flag) {
  console.error("Usage: yarn update-idl [--latest <file>]");
  process.exit(1);
} else {
  const { dawn } = JSON.parse(
    readFileSync(join(root, "binaries.json"), "utf-8")
  );
  const deps = Buffer.from(
    await get(
      `https://dawn.googlesource.com/dawn/+/${dawn.commit}/DEPS?format=TEXT`
    ),
    "base64"
  ).toString("utf-8");
  const revision = /gpuweb\/gpuweb@([0-9a-f]{40})/.exec(deps)?.[1];
  if (!revision) {
    throw new Error("Dawn's DEPS does not name a revision of gpuweb.");
  }
  write(
    join(root, "src/__tests__/assets/webgpu.idl"),
    await get(
      `https://raw.githubusercontent.com/gpuweb/gpuweb/${revision}/webgpu.idl`
    ),
    `// Written by \`yarn update-idl\`: do not edit.\n// Dawn: ${dawn.commit}\n// gpuweb: ${revision}`
  );
}
