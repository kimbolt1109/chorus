// Stages everything the Tauri shell's installer must carry so that Uriel runs on a PC without
// Node: node.exe, the bundled server, the web UI and node-pty's JS and native files. The folder is
// apps/shell/src-tauri/resources; tauri.conf.json maps it whole onto the app's resource folder
// (bundle.resources), so the layout below is the installed layout:
//
//   node/node.exe                 the Node that runs this script, copied (Node 24 only)
//   server/index.js               apps/server bundled by esbuild (everything but node-pty)
//   server/package.json           says index.js is an ES module; without it Node first tries to
//                                 compile it as CommonJS, and warns
//   server/native/                uriel-launcher.exe, which starts the agent CLIs, and
//                                 win-console-helper.exe, when the .NET compiler built it
//   web/                          apps/web/dist
//   node_modules/node-pty/        package.json, lib/ (with shared/ and worker/), prebuilds/win32-x64
//
// Run through `pnpm run package:shell`, which builds the workspace first and runs `tauri build`
// afterwards. No network is used.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, copyFile, mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";

import { build } from "esbuild";

import { checkStagedApp } from "./stage-checks.mjs";

const REQUIRED_NODE_MAJOR = 24;
const root = fileURLToPath(new URL("..", import.meta.url));
const stageDir = join(root, "apps", "shell", "src-tauri", "resources");
const webDist = join(root, "apps", "web", "dist");
const nativeBuilt = join(root, "apps", "server", "dist", "native");
const serverRequire = createRequire(join(root, "apps", "server", "package.json"));
const nodePtyDir = dirname(serverRequire.resolve("node-pty/package.json"));
const nodePtyStage = join(stageDir, "node_modules", "node-pty");

// Bundled CommonJS dependencies (ws, for one) call require() for Node built-ins; ESM output needs
// a real require in scope for those calls.
const REQUIRE_BANNER =
  "import { createRequire as __chorusCreateRequire } from 'node:module'; const require = __chorusCreateRequire(import.meta.url);";

// What the installed layout must contain. node-pty's lib/shared and lib/worker are listed because
// a flattening copy (the spike's glob mapping) dropped them.
const REQUIRED_FILES = [
  ["node", "node.exe"],
  ["server", "index.js"],
  ["server", "package.json"],
  ["server", "native", "uriel-launcher.exe"],
  ["web", "index.html"],
  ["node_modules", "node-pty", "package.json"],
  ["node_modules", "node-pty", "lib", "index.js"],
  ["node_modules", "node-pty", "lib", "shared", "conout.js"],
  ["node_modules", "node-pty", "lib", "worker", "conoutSocketWorker.js"],
  ["node_modules", "node-pty", "prebuilds", "win32-x64", "conpty.node"],
  ["node_modules", "node-pty", "prebuilds", "win32-x64", "pty.node"],
];

assertSupportedRuntime();
if (!existsSync(join(webDist, "index.html"))) {
  throw new Error("apps/web/dist is missing. Run `pnpm run build` first.");
}

await rm(stageDir, { recursive: true, force: true });
await mkdir(stageDir, { recursive: true });

step(`Copying node.exe (${process.version}) from ${process.execPath}`);
await mkdir(join(stageDir, "node"));
await copyFile(process.execPath, join(stageDir, "node", "node.exe"));
await copyNodeLicense();

step("Bundling the server");
await build({
  bundle: true,
  platform: "node",
  target: "node24",
  logLevel: "warning",
  legalComments: "eof",
  // esbuild's default for a node bundle prefers "main", which for jsonc-parser is a UMD file that
  // require()s its own parts by relative path at run time, and those are not in the bundle.
  mainFields: ["module", "main"],
  entryPoints: [join(root, "apps", "server", "src", "index.ts")],
  format: "esm",
  outfile: join(stageDir, "server", "index.js"),
  external: ["node-pty", "bufferutil", "utf-8-validate"],
  banner: { js: REQUIRE_BANNER },
});
await writeFile(join(stageDir, "server", "package.json"), '{ "type": "module" }\n');
await addNativePrograms();

step("Copying the web UI and node-pty");
await cp(webDist, join(stageDir, "web"), { recursive: true });
await mkdir(nodePtyStage, { recursive: true });
await cp(join(nodePtyDir, "package.json"), join(nodePtyStage, "package.json"));
await cp(join(nodePtyDir, "LICENSE"), join(nodePtyStage, "LICENSE"));
await cp(join(nodePtyDir, "lib"), join(nodePtyStage, "lib"), {
  recursive: true,
  filter: (source) => !/\.(test\.js|map)$/.test(source),
});
await cp(join(nodePtyDir, "prebuilds", "win32-x64"), join(nodePtyStage, "prebuilds", "win32-x64"), {
  recursive: true,
  filter: (source) => !source.endsWith(".pdb"),
});
await cp(join(root, "LICENSE"), join(stageDir, "LICENSE"));

step("Checking the staged layout");
for (const parts of REQUIRED_FILES) {
  const file = join(stageDir, ...parts);
  if (!existsSync(file)) throw new Error(`The staged folder lacks ${parts.join("/")}.`);
}
await checkStagedApp({
  stageDir,
  node: join(stageDir, "node", "node.exe"),
  callerEnv: process.env,
  say: (line) => process.stdout.write(`${line}\n`),
});

const { files, bytes } = await measure(stageDir);
process.stdout.write(
  `\nStaged ${files} files, ${formatMegabytes(bytes)}, in ${stageDir}\nNext: tauri build --bundles nsis (pnpm run package:shell does it).\n`,
);

function step(label) {
  process.stdout.write(`- ${label}\n`);
}

function formatMegabytes(bytes) {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function assertSupportedRuntime() {
  if (process.platform !== "win32" || process.arch !== "x64") {
    throw new Error("package:shell builds the Windows x64 installer and must run on Windows x64.");
  }
  const major = Number(process.versions.node.split(".")[0]);
  if (major !== REQUIRED_NODE_MAJOR) {
    throw new Error(
      `package:shell copies the Node that runs it (${process.execPath}) into the installer, and the server targets Node ${REQUIRED_NODE_MAJOR}. This is Node ${process.versions.node}. Run it with Node ${REQUIRED_NODE_MAJOR}.`,
    );
  }
}

/** The official Node builds ship no license file beside node.exe, so say what the file is. */
async function copyNodeLicense() {
  const beside = join(dirname(process.execPath), "LICENSE");
  const target = join(stageDir, "node", "LICENSE");
  if (existsSync(beside)) {
    await copyFile(beside, target);
    return;
  }
  await writeFile(
    target,
    [
      `node.exe in this folder is Node.js ${process.version}, copyright OpenJS Foundation and Node.js contributors.`,
      "Node.js is released under the MIT license; its full text, with the licenses of the parts it bundles,",
      "is at https://github.com/nodejs/node/blob/main/LICENSE",
      "",
    ].join("\r\n"),
  );
}

/** Builds and stages the launcher and the universal terminal's keystroke injector. */
async function addNativePrograms() {
  execFileSync(process.execPath, [join(root, "scripts", "build-native.mjs")], { stdio: "inherit" });
  await mkdir(join(stageDir, "server", "native"), { recursive: true });
  for (const name of ["uriel-launcher.exe", "win-console-helper.exe"]) {
    if (!existsSync(join(nativeBuilt, name))) continue;
    await copyFile(join(nativeBuilt, name), join(stageDir, "server", "native", name));
  }
  if (!existsSync(join(stageDir, "server", "native", "win-console-helper.exe"))) {
    process.stdout.write(
      "  warning: win-console-helper.exe was not built (no .NET Framework compiler?); the universal terminal source will be unavailable.\n",
    );
  }
}

async function measure(folder) {
  let files = 0;
  let bytes = 0;
  for (const entry of await readdir(folder, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    files += 1;
    bytes += (await stat(join(entry.parentPath, entry.name))).size;
  }
  return { files, bytes };
}
