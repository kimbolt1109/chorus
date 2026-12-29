import { spawn, type ChildProcessByStdio } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";

import { RpcSocket } from "@tests/support/rpcSocket.js";

vi.setConfig({ testTimeout: 240_000, hookTimeout: 60_000 });

type ServerChild = ChildProcessByStdio<Writable, Readable, Readable>;

interface RunningServer {
  child: ServerChild;
  dataDir: string;
  token: string;
  stdoutLines: string[];
  exit: Promise<number | null>;
  ready: Promise<number>;
}

const SERVER_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
/** The server starts from its source here, and translating all of it is slow on a busy PC. */
const READY_TIMEOUT_MS = 150_000;
const EXIT_TIMEOUT_MS = 10_000;

const children: ServerChild[] = [];
const dataDirs: string[] = [];

afterEach(async () => {
  for (const child of children.splice(0)) {
    if (child.exitCode !== null || child.signalCode !== null) continue;
    child.kill();
    await once(child, "exit");
  }
  for (const dir of dataDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

// Where the server looks for the owner's installed agent CLIs. They point at an empty folder so the
// server does not start probing (and later wait on) real Claude or Codex installs while shutting down.
const TOOL_LOCATION_VARIABLES = new Set(["PATH", "APPDATA", "LOCALAPPDATA"]);

/**
 * Starts the source entry point in a fresh Node process, the way `pnpm dev` does (tsx). `prepare`
 * may put tools into the empty folder and return more variables.
 */
function startServer(
  prepare: (dataDir: string, toolsDir: string) => NodeJS.ProcessEnv = () => ({}),
): RunningServer {
  const dataDir = mkdtempSync(join(tmpdir(), "chorus-shell-stdio-"));
  dataDirs.push(dataDir);
  const noTools = join(dataDir, "no-tools");
  mkdirSync(noTools);
  const token = randomBytes(32).toString("base64url");
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    const name = key.toUpperCase();
    if (!name.startsWith("APP_") && !TOOL_LOCATION_VARIABLES.has(name)) env[key] = value;
  }
  Object.assign(env, {
    PATH: noTools,
    APPDATA: noTools,
    LOCALAPPDATA: noTools,
    APP_SHELL_STDIO: "1",
    APP_PORT: "0",
    APP_HOST: "127.0.0.1",
    APP_SESSION_TOKEN: token,
    APP_DATA_DIR: dataDir,
    APP_LOG_LEVEL: "error",
    ...prepare(dataDir, noTools),
  });

  const child = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], {
    cwd: SERVER_ROOT,
    env,
    stdio: ["pipe", "pipe", "pipe"],
    shell: false,
    windowsHide: true,
  });
  children.push(child);

  const stdoutLines: string[] = [];
  let stderrTail = "";
  const exit = new Promise<number | null>((resolveExit) => {
    child.once("exit", (code) => resolveExit(code));
  });
  const ready = new Promise<number>((resolveReady, rejectReady) => {
    const timer = setTimeout(
      () => rejectReady(new Error(`no chorus.ready line within ${READY_TIMEOUT_MS} ms`)),
      READY_TIMEOUT_MS,
    );
    let buffer = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      buffer += chunk;
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        stdoutLines.push(line);
        const port = readyPort(line);
        if (port !== null) {
          clearTimeout(timer);
          resolveReady(port);
        }
      }
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderrTail = `${stderrTail}${chunk}`.slice(-2_000);
    });
    child.once("error", (error) => {
      clearTimeout(timer);
      rejectReady(error);
    });
    void exit.then((code) => {
      clearTimeout(timer);
      rejectReady(
        new Error(`server exited with code ${String(code)} before it was ready: ${stderrTail}`),
      );
    });
  });
  // A failed start is reported by the test that awaits `ready`; keep it from also being unhandled.
  ready.catch(() => undefined);

  return { child, dataDir, token, stdoutLines, exit, ready };
}

function readyPort(line: string): number | null {
  try {
    const value: unknown = JSON.parse(line);
    if (typeof value !== "object" || value === null) return null;
    const message = value as Record<string, unknown>;
    return message.type === "chorus.ready" &&
      typeof message.port === "number" &&
      Number.isInteger(message.port) &&
      message.port > 0
      ? message.port
      : null;
  } catch {
    return null;
  }
}

function exitWithin(server: RunningServer, ms: number): Promise<number | null | "timeout"> {
  return new Promise((resolveExit) => {
    const timer = setTimeout(() => resolveExit("timeout"), ms);
    void server.exit.then((code) => {
      clearTimeout(timer);
      resolveExit(code);
    });
  });
}

describe("shell link over stdin and stdout", () => {
  it("announces the bound port, serves health, and exits cleanly when asked", async () => {
    const server = startServer();

    const port = await server.ready;
    const health = await fetch(`http://127.0.0.1:${port}/api/health`);
    expect(health.ok).toBe(true);
    expect(await health.json()).toMatchObject({ ok: true });

    server.child.stdin.write('{"type":"chorus.shutdown"}\n');

    expect(await exitWithin(server, EXIT_TIMEOUT_MS)).toBe(0);
    // The launch URL carries the session token; a shell that started the server already knows it.
    expect(server.stdoutLines.join("\n")).not.toContain(server.token);
    expect(server.stdoutLines.every((line) => line.startsWith('{"type":"chorus.'))).toBe(true);
  });

  it("reports how many agents are working right after it is ready", async () => {
    const server = startServer();

    const port = await server.ready;
    server.child.stdin.write('{"type":"chorus.shutdown"}\n');
    expect(await exitWithin(server, EXIT_TIMEOUT_MS)).toBe(0);

    expect(server.stdoutLines.slice(0, 2)).toEqual([
      JSON.stringify({ type: "chorus.ready", port }),
      JSON.stringify({ type: "chorus.busy", working: 0 }),
    ]);
  });

  it("exits cleanly when its input closes", async () => {
    const server = startServer();

    await server.ready;
    server.child.stdin.end();

    expect(await exitWithin(server, EXIT_TIMEOUT_MS)).toBe(0);
  });

  it("ends when its input closes even while a request never finishes", async () => {
    const server = startServer();

    const port = await server.ready;
    const client = connect(port, "127.0.0.1");
    client.on("error", () => undefined);
    client.write(
      [
        "POST /api/attachments?name=a.png HTTP/1.1",
        `Host: 127.0.0.1:${port}`,
        `Authorization: Bearer ${server.token}`,
        "Content-Type: image/png",
        "Content-Length: 100000",
        // Answered as soon as the server has the request, which then waits for the rest of its file.
        "Expect: 100-continue",
        "",
        "part",
      ].join("\r\n"),
    );
    const [answer] = (await once(client, "data")) as [Buffer];
    expect(answer.toString()).toContain("100 Continue");
    server.child.stdin.end();

    expect(await exitWithin(server, EXIT_TIMEOUT_MS)).toBe(0);
    client.destroy();
  });

  it("ends when its input closes even while something in it never finishes", async () => {
    const server = startServer((_dataDir, toolsDir) => {
      const preload = join(toolsDir, "neverCloses.mjs");
      writeFileSync(
        preload,
        'import { Server } from "node:http";\nServer.prototype.close = function () { return this; };\n',
      );
      return { NODE_OPTIONS: `--import=${pathToFileURL(preload).href}` };
    });

    await server.ready;
    server.child.stdin.end();

    expect(await exitWithin(server, 2 * EXIT_TIMEOUT_MS)).toBe(1);
  });
});

describe("the folder for compiled code", () => {
  it.runIf(process.platform === "win32")(
    "is filled while the server runs, and unknown to the commands the server runs",
    async () => {
      const server = startServer((dataDir, toolsDir) => {
        writeFileSync(
          join(toolsDir, "claude.cmd"),
          '@echo [%NODE_COMPILE_CACHE%] > "%~dp0seen-by-%~1.txt"\r\n',
        );
        return {
          NODE_COMPILE_CACHE: join(dataDir, "compiled"),
          PATH: `${toolsDir};${join(process.env.SystemRoot ?? "C:\\Windows", "System32")}`,
          USERPROFILE: toolsDir,
        };
      });
      const port = await server.ready;
      const rpc = new RpcSocket(`ws://127.0.0.1:${port}/ws?token=${server.token}`);
      await rpc.ready();
      await rpc.call("backends.list", {});
      rpc.close();
      const seen = readFileSync(join(server.dataDir, "no-tools", "seen-by-auth.txt"), "utf8");
      expect(seen.trim()).toBe("[]");

      const compiled = join(server.dataDir, "compiled");
      const files = () => (existsSync(compiled) ? readdirSync(compiled, { recursive: true }) : []);
      await vi.waitFor(() => expect(files().length).toBeGreaterThan(1), {
        timeout: 60_000,
        interval: 250,
      });
      expect(server.child.exitCode).toBeNull();
      server.child.stdin.end();
      expect(await exitWithin(server, EXIT_TIMEOUT_MS)).toBe(0);
    },
  );
});
