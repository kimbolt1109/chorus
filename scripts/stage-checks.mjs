// What package-shell.mjs checks in the staged app before it goes into an installer. Both checks start
// programs, so everything they start gets the environment of stage-environment.mjs and no other.
/* global fetch -- Node's */
import { execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clearTimeout, setTimeout } from "node:timers";

import { stageEnvironment, stageFolders } from "./stage-environment.mjs";

/**
 * Throws when the app in `stageDir` cannot open a terminal or serve its web UI on `node`. `say` gets
 * each line of progress; `callerEnv` is only asked for what belongs to Windows.
 */
export async function checkStagedApp({ stageDir, node, callerEnv, say }) {
  const home = await mkdtemp(join(tmpdir(), "uriel-stage-home-"));
  try {
    const env = await environmentWithoutNode(callerEnv, home);

    say("- Checking that node-pty loads and spawns a terminal in the staged Node");
    verifyNodePty({ stageDir, node }, env);

    say("- Checking that the staged server starts and serves the web UI");
    await verifyServer({ stageDir, node, say }, env);
  } finally {
    await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  }
}

/** The environment of both checks: an empty home, the system folders on PATH, and no Node. */
async function environmentWithoutNode(callerEnv, home) {
  const env = stageEnvironment(callerEnv, home);
  const hit = env.PATH.split(";").find((dir) => existsSync(join(dir, "node.exe")));
  if (hit !== undefined) throw new Error(`There is a node.exe in ${hit}; the check needs none.`);
  for (const folder of stageFolders(home)) await mkdir(folder, { recursive: true });
  return env;
}

/** Spawns a real pseudo-terminal through the staged Node and the staged node-pty. */
function verifyNodePty({ stageDir, node }, env) {
  const probe = [
    `const pty = require(${JSON.stringify(join(stageDir, "node_modules", "node-pty"))});`,
    "const term = pty.spawn('cmd.exe', ['/d', '/c', 'echo chorus-pty-ok'], {});",
    "let output = '';",
    "term.onData((data) => { output += data; });",
    "term.onExit(() => {",
    "  if (!output.includes('chorus-pty-ok')) { console.error(output); process.exit(1); }",
    "  process.exit(0);",
    "});",
  ].join("\n");
  execFileSync(node, ["-e", probe], {
    env,
    stdio: "inherit",
    timeout: 30_000,
  });
}

/**
 * Runs the staged server on the staged Node the way the shell does, and talks to it. It runs from a
 * copy outside this repository, because Node looks upwards for a package.json and for modules: in
 * the stage folder it would find the repository's, and on a user's PC perhaps one without a type.
 */
async function verifyServer({ stageDir, node, say }, env) {
  const dataDir = await mkdtemp(join(tmpdir(), "uriel-stage-check-"));
  const compileCache = join(dataDir, "node-compile-cache");
  const app = join(dataDir, "app");
  await cp(join(stageDir, "server"), join(app, "server"), { recursive: true });
  await symlink(join(stageDir, "node_modules"), join(app, "node_modules"), "junction");
  await writeFile(join(app, "package.json"), "{}\n");
  const child = spawn(node, [join(app, "server", "index.js")], {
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
    say(
      `  server on port ${port}: health ok, web UI served, compiled code kept for the next start`,
    );
    // Stopping is cleanup here, not part of what is checked: the server takes 7 to 12 s to stop
    // when idle, bundled or not (and the shell ends it after 8 s anyway), so do not wait for it.
    child.stdin.write('{"type":"chorus.shutdown"}\n');
    const code = await Promise.race([exited, delay(15_000).then(() => "timeout")]);
    if (code === "timeout") say("  the server was still stopping after 15 s; ended it");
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
