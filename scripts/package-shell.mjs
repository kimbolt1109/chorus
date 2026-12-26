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
/* global fetch -- Node's */
import { execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import {
  cp,
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { clearTimeout, setTimeout } from "node:timers";
import { fileURLToPath, URL } from "node:url";

import { build } from "esbuild";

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
const env = environmentWithoutNode();

step("Checking that node-pty loads and spawns a terminal in the staged Node");
verifyNodePty();

step("Checking that the staged server starts and serves the web UI");
await verifyServer(env);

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

/** The environment the installed app must work in: system folders on PATH, and no Node. */
function environmentWithoutNode() {
  const system = process.env.SystemRoot ?? "C:\\Windows";
  const path = [
    join(system, "System32"),
    system,
    join(system, "System32", "Wbem"),
    join(system, "System32", "WindowsPowerShell", "v1.0"),
  ];
  const hit = path.find((dir) => existsSync(join(dir, "node.exe")));
  if (hit !== undefined) throw new Error(`There is a node.exe in ${hit}; the check needs none.`);
  // Windows names the variable "Path"; drop every spelling so exactly one PATH is left.
  const clean = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!["PATH", "ELECTRON_RUN_AS_NODE"].includes(key.toUpperCase())) clean[key] = value;
  }
  clean.PATH = path.join(";");
  return clean;
}

/** Spawns a real pseudo-terminal through the staged Node and the staged node-pty. */
function verifyNodePty() {
  const probe = [
    `const pty = require(${JSON.stringify(nodePtyStage)});`,
    "const term = pty.spawn('cmd.exe', ['/d', '/c', 'echo chorus-pty-ok'], {});",
    "let output = '';",
    "term.onData((data) => { output += data; });",
    "term.onExit(() => {",
    "  if (!output.includes('chorus-pty-ok')) { console.error(output); process.exit(1); }",
    "  process.exit(0);",
    "});",
  ].join("\n");
  execFileSync(join(stageDir, "node", "node.exe"), ["-e", probe], {
    env: environmentWithoutNode(),
    stdio: "inherit",
    timeout: 30_000,
  });
}

/**
 * Runs the staged server on the staged Node the way the shell does, and talks to it. It runs from a
 * copy outside this repository, because Node looks upwards for a package.json and for modules: in
 * the stage folder it would find the repository's, and on a user's PC perhaps one without a type.
 */
async function verifyServer(env) {
  const dataDir = await mkdtemp(join(tmpdir(), "uriel-stage-check-"));
  const compileCache = join(dataDir, "node-compile-cache");
  const app = join(dataDir, "app");
  await cp(join(stageDir, "server"), join(app, "server"), { recursive: true });
  await symlink(join(stageDir, "node_modules"), join(app, "node_modules"), "junction");
  await writeFile(join(app, "package.json"), "{}\n");
  const child = spawn(join(stageDir, "node", "node.exe"), [join(app, "server", "index.js")], {
    env: {
      ...env,
      APP_PORT: "0",
      APP_HOST: "127.0.0.1",
      APP_DATA_DIR: dataDir,
      NODE_COMPILE_CACHE: compileCache,
      APP_WEB_DIR: join(stageDir, "web"),
      APP_LOG_LEVEL: "warn",
      APP_SHELL_STDIO: "1",
    },
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  let stderr = "";
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  const exited = new Promise((done) => child.once("exit", (code) => done(code)));
  try {
    const port = await readyPort(child, exited);
    const health = await fetch(`http://127.0.0.1:${port}/api/health`);
    const body = await health.json();
    if (health.status !== 200 || body.ok !== true) {
      throw new Error(`/api/health answered ${health.status} ${JSON.stringify(body)}`);
    }
    const page = await fetch(`http://127.0.0.1:${port}/`);
    const html = await page.text();
    if (page.status !== 200 || !html.includes("<html")) {
      throw new Error(`The web UI did not load: GET / answered ${page.status}`);
    }
    if (stderr.includes("MODULE_TYPELESS_PACKAGE_JSON")) {
      throw new Error("Node had to find out that server/index.js is an ES module.");
    }
    await waitForFiles(compileCache);
    process.stdout.write(
      `  server on port ${port}: health ok, web UI served, compiled code kept for the next start\n`,
    );
    // Stopping is cleanup here, not part of what is checked: the server takes 7 to 12 s to stop
    // when idle, bundled or not (and the shell ends it after 8 s anyway), so do not wait for it.
    child.stdin.write('{"type":"chorus.shutdown"}\n');
    const code = await Promise.race([exited, delay(15_000).then(() => "timeout")]);
    if (code === "timeout")
      process.stdout.write("  the server was still stopping after 15 s; ended it\n");
  } catch (error) {
    const detail = stderr.trim() === "" ? "" : `\nserver stderr:\n${stderr.trim()}`;
    throw new Error(`${error instanceof Error ? error.message : String(error)}${detail}`, {
      cause: error,
    });
  } finally {
    if (child.exitCode === null) child.kill();
    await rm(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  }
}

/** Resolves with the port from the server's `chorus.ready` line. */
function readyPort(child, exited) {
  return new Promise((resolve, reject) => {
    let buffered = "";
    const timer = setTimeout(
      () => reject(new Error("The staged server did not report chorus.ready within 20 s.")),
      20_000,
    );
    exited.then((code) => {
      clearTimeout(timer);
      reject(new Error(`The staged server exited (code ${code}) before it was ready.`));
    });
    child.stdout.on("data", (chunk) => {
      buffered += chunk;
      for (const line of buffered.split("\n")) {
        try {
          const message = JSON.parse(line);
          if (message.type === "chorus.ready") {
            clearTimeout(timer);
            resolve(message.port);
          }
        } catch {
          // a partial line, or output that is not the protocol
        }
      }
    });
  });
}

/** The server keeps its compiled code a while after its start, so that a kill does not lose it. */
async function waitForFiles(folder) {
  const deadline = Date.now() + 20_000;
  const hasFiles = async () =>
    existsSync(folder) &&
    (await readdir(folder, { recursive: true, withFileTypes: true })).some((entry) =>
      entry.isFile(),
    );
  while (!(await hasFiles())) {
    if (Date.now() > deadline) throw new Error(`The staged server wrote nothing to ${folder}.`);
    await delay(250);
  }
}

function delay(ms) {
  return new Promise((done) => setTimeout(done, ms));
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
