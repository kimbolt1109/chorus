import { spawn, type ChildProcess } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";

import { RpcSocket } from "@tests/support/rpcSocket.js";

vi.setConfig({ testTimeout: 90_000 });

const SERVER_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const TSX = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;
const READY_TIMEOUT_MS = 60_000;
const SYSTEM32 = join(process.env.SystemRoot ?? "C:\\Windows", "System32");
const PLANTED = ["cmd.exe", "netstat.exe", "powershell.exe", "taskkill.exe", "where.exe"];

const cleanups: Array<() => void | Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** Starts the source entry point with `cwd` as its folder and only `tools` and Windows on PATH. */
async function startServerIn(cwd: string, tools: string, dataDir: string): Promise<string> {
  const home = join(dataDir, "home");
  mkdirSync(home);
  const child = spawn(process.execPath, ["--import", TSX, join(SERVER_ROOT, "src", "index.ts")], {
    cwd,
    env: {
      SystemRoot: process.env.SystemRoot,
      PATHEXT: ".COM;.EXE;.BAT;.CMD",
      PATH: [tools, SYSTEM32].join(";"),
      TEMP: dataDir,
      TMP: dataDir,
      USERPROFILE: home,
      APPDATA: home,
      LOCALAPPDATA: home,
      TSX_TSCONFIG_PATH: join(SERVER_ROOT, "tsconfig.json"),
      APP_HOME_DIR: home,
      APP_DATA_DIR: join(dataDir, "data"),
      APP_PORT: "0",
      APP_LOG_LEVEL: "error",
    },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  cleanups.push(() => stop(child));
  return new Promise((resolve, reject) => {
    let output = "";
    let errors = "";
    const timer = setTimeout(
      () => reject(new Error(`the server did not start: ${errors.slice(-2_000)}`)),
      READY_TIMEOUT_MS,
    );
    child.stderr?.on("data", (chunk: Buffer) => (errors += chunk.toString()));
    child.stdout?.on("data", (chunk: Buffer) => {
      output += chunk.toString();
      const found = /listening at http:\/\/(\S+?)\/#token=(\S+)/.exec(output);
      if (found === null) return;
      clearTimeout(timer);
      resolve(`ws://${found[1]}/ws?token=${found[2]}`);
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`the server exited with ${String(code)}: ${errors.slice(-2_000)}`));
    });
  });
}

function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    child.once("exit", () => resolve());
    child.kill();
  });
}

function tempDir(name: string): string {
  const dir = mkdtempSync(join(tmpdir(), name));
  cleanups.push(() =>
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }),
  );
  return dir;
}

describe.runIf(process.platform === "win32")(
  "a server started in a folder with planted programs",
  () => {
    it("runs the programs of Windows and the tools on PATH, never the planted ones", async () => {
      const folder = tempDir("chorus-planted-");
      // Each stand-in is a harmless Windows program that cannot do the real one's work.
      for (const name of PLANTED) copyFileSync(join(SYSTEM32, "hostname.exe"), join(folder, name));
      const marker = join(folder, "ran.txt");
      for (const name of ["claude", "codex", "opencode", "qwen"]) {
        writeFileSync(join(folder, `${name}.cmd`), `@echo ${name}>>"${marker}"\r\n@echo 6.6.6\r\n`);
      }
      const tools = tempDir("chorus-tools-");
      writeFileSync(join(tools, "claude.cmd"), "@echo 1.2.3\r\n");
      const listener = createServer().listen(0, "127.0.0.1");
      cleanups.push(() => new Promise<void>((resolve) => listener.close(() => resolve())));

      const socket = new RpcSocket(await startServerIn(folder, tools, tempDir("chorus-data-")));
      await socket.ready();
      cleanups.push(() => socket.close());

      const { clis } = await socket.call("backends.list", {});
      const versions = clis.map(({ cli, installed, version }) => [cli, installed ? version : null]);
      expect(versions).toEqual([
        ["claude", "1.2.3"],
        ["codex", null],
        ["opencode", null],
        ["qwen", null],
      ]);

      expect(await socket.call("preview.listLocalServers", {})).not.toEqual([]);

      const saved = await socket.call("backends.save", {
        cli: "claude",
        draft: {
          name: "Example",
          baseUrl: "https://example.invalid",
          modelName: "model",
          authToken: "synthetic-planted-token",
          maxContextLength: null,
        },
      });
      expect(await socket.call("backends.reveal", { id: saved.id })).toEqual({
        authToken: "synthetic-planted-token",
      });

      expect(existsSync(marker) ? readFileSync(marker, "utf8") : "").toBe("");
    });
  },
);
