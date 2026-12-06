import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  buildServerLaunchSpec,
  createServerSupervisor,
  parseListeningPort,
} from "./serverSupervisor.js";

const tempDirs: string[] = [];

function makeTempScript(filename: string, code: string): string {
  const dir = mkdtempSync(join(tmpdir(), "chorus-supervisor-"));
  tempDirs.push(dir);
  const filePath = join(dir, filename);
  writeFileSync(filePath, code, "utf8");
  return filePath;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("parseListeningPort", () => {
  it("parses the valid listening port announced over IPC", () => {
    expect(parseListeningPort({ type: "chorus.ready", port: 45123 })).toBe(45123);
  });

  it("ignores logs, unrelated messages, and out-of-range ports", () => {
    expect(parseListeningPort("Server starting...")).toBeNull();
    expect(parseListeningPort({ port: 8080 })).toBeNull();
    expect(parseListeningPort({ type: "chorus.ready", port: 0 })).toBeNull();
    expect(parseListeningPort({ type: "chorus.ready", port: 70000 })).toBeNull();
    expect(parseListeningPort({ type: "request", port: 8080 })).toBeNull();
  });
});

describe("buildServerLaunchSpec", () => {
  it("launches node directly when unpackaged and Electron with ELECTRON_RUN_AS_NODE when packaged", () => {
    const devSpec = buildServerLaunchSpec({
      serverEntry: "C:/app/server/dist/index.js",
      port: 0,
      sessionToken: "tok-123",
      webDir: "C:/app/web/dist",
      dataDir: "C:/data",
      logLevel: "info",
      env: { PATH: "C:/bin", ELECTRON_RUN_AS_NODE: "1" },
      isPackaged: false,
    });
    expect(devSpec.command).toBe("node");
    expect(devSpec.args).toEqual(["C:/app/server/dist/index.js"]);
    expect(devSpec.env.APP_PORT).toBe("0");
    expect(devSpec.env.APP_HOST).toBe("127.0.0.1");
    expect(devSpec.env.APP_SESSION_TOKEN).toBe("tok-123");
    expect(devSpec.env.APP_WEB_DIR).toBe("C:/app/web/dist");
    expect(devSpec.env.APP_DATA_DIR).toBe("C:/data");
    expect(devSpec.env.ELECTRON_RUN_AS_NODE).toBeUndefined();

    const packagedSpec = buildServerLaunchSpec({
      serverEntry: "C:/app/server/dist/index.js",
      port: 4317,
      sessionToken: "tok-456",
      webDir: "C:/app/web/dist",
      dataDir: "C:/data",
      logLevel: "warn",
      env: { PATH: "C:/bin" },
      isPackaged: true,
      execPath: "C:/Program Files/Chorus/Chorus.exe",
    });
    expect(packagedSpec.command).toBe("C:/Program Files/Chorus/Chorus.exe");
    expect(packagedSpec.env.ELECTRON_RUN_AS_NODE).toBe("1");
    expect(packagedSpec.env.APP_PORT).toBe("4317");
  });
});

describe("createServerSupervisor", () => {
  it("discovers an OS-assigned ephemeral port from the child and checks /api/health", async () => {
    const script = makeTempScript(
      "stub-server.mjs",
      `
import { createServer } from "node:http";
const port = Number(process.env.APP_PORT ?? 0);
const server = createServer((req, res) => {
  if (req.url === "/api/health") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, protocol: 1 }));
    return;
  }
  res.writeHead(404);
  res.end();
});
server.listen(port, "127.0.0.1", () => {
  const addr = server.address();
  process.send({ type: "chorus.ready", port: addr.port });
});
process.on("message", ({ type }) => {
  if (type === "chorus.shutdown") server.close(() => process.exit(0));
});
`,
    );

    const supervisor = createServerSupervisor({
      serverEntry: script,
      port: 0,
      sessionToken: "secret-token",
      webDir: join(tmpdir(), "web"),
      dataDir: join(tmpdir(), "data"),
      logLevel: "info",
      env: { PATH: process.env.PATH },
      pollIntervalMs: 25,
      startupTimeoutMs: 5_000,
    });

    try {
      const started = await supervisor.start();
      expect(started.port).toBeGreaterThan(0);
      expect(started.origin).toBe(`http://127.0.0.1:${started.port}`);
      expect(supervisor.isRunning()).toBe(true);
      expect(supervisor.port()).toBe(started.port);
    } finally {
      await supervisor.stop();
    }
    expect(supervisor.isRunning()).toBe(false);
  });

  it("passes APP_PORT=0 through to Node and lets the child clean up before it exits", async () => {
    const script = makeTempScript(
      "quiet-server.mjs",
      `
import { createServer } from "node:http";
import { writeFileSync } from "node:fs";
const port = Number(process.env.APP_PORT);
if (port !== 0) process.exit(2);
const server = createServer((req, res) => {
  if (req.url === "/api/health") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
    return;
  }
  res.writeHead(404);
  res.end();
});
server.listen(port, "127.0.0.1", () => {
  process.send({ type: "chorus.ready", port: server.address().port });
});
process.on("message", ({ type }) => {
  if (type === "chorus.shutdown") server.close(() => {
    writeFileSync(import.meta.filename + ".stopped", "clean shutdown");
    process.exit(0);
  });
});
`,
    );

    const supervisor = createServerSupervisor({
      serverEntry: script,
      port: 0,
      sessionToken: "secret-token",
      webDir: join(tmpdir(), "web"),
      dataDir: join(tmpdir(), "data"),
      logLevel: "info",
      env: { PATH: process.env.PATH },
      pollIntervalMs: 25,
      startupTimeoutMs: 5_000,
    });

    try {
      const started = await supervisor.start();
      expect(started.port).toBeGreaterThan(0);
      expect(supervisor.isRunning()).toBe(true);
    } finally {
      await supervisor.stop();
    }
    expect(supervisor.isRunning()).toBe(false);
    expect(readFileSync(`${script}.stopped`, "utf8")).toBe("clean shutdown");
  });

  it("captures stderr when the server crashes before becoming healthy", async () => {
    const script = makeTempScript(
      "crash-server.mjs",
      `
console.error("fatal: database locked");
process.exit(42);
`,
    );

    const supervisor = createServerSupervisor({
      serverEntry: script,
      port: 0,
      sessionToken: "secret-token",
      webDir: join(tmpdir(), "web"),
      dataDir: join(tmpdir(), "data"),
      logLevel: "error",
      env: { PATH: process.env.PATH },
      pollIntervalMs: 25,
      startupTimeoutMs: 3_000,
    });

    await expect(supervisor.start()).rejects.toThrow(/code 42[\s\S]*fatal: database locked/);
    expect(supervisor.isRunning()).toBe(false);
  });

  it("invokes Windows process-tree kill when a child ignores graceful shutdown", async () => {
    const fakeChild = new EventEmitter() as ChildProcess;
    let exitCode: number | null = null;
    Object.defineProperties(fakeChild, {
      pid: { value: 98765, configurable: true },
      stdout: { value: null, configurable: true },
      stderr: { value: null, configurable: true },
      connected: { value: true, configurable: true },
      exitCode: { get: () => exitCode, configurable: true },
      signalCode: { get: () => null, configurable: true },
    });
    const killSpy = vi.fn((signal?: NodeJS.Signals) => {
      if (signal === "SIGKILL") {
        exitCode = 1;
        fakeChild.emit("exit", 1, "SIGKILL");
      }
      return true;
    });
    fakeChild.kill = killSpy as unknown as ChildProcess["kill"];
    const sendSpy = vi.fn(() => true);
    fakeChild.send = sendSpy as ChildProcess["send"];

    const treeKillSpy = vi.fn(async () => {
      exitCode = 1;
      fakeChild.emit("exit", 1, null);
    });

    const supervisor = createServerSupervisor({
      serverEntry: "server.js",
      port: 43210,
      sessionToken: "tok",
      webDir: "web",
      dataDir: "data",
      logLevel: "info",
      env: {},
      platform: "win32",
      stopGraceMs: 30,
      pollIntervalMs: 10,
      spawnProcess: (() => {
        queueMicrotask(() => fakeChild.emit("message", { type: "chorus.ready", port: 43210 }));
        return fakeChild;
      }) as unknown as typeof import("node:child_process").spawn,
      fetchFn: (async () =>
        new Response(JSON.stringify({ ok: true }), { status: 200 })) as unknown as typeof fetch,
      killProcessTree: treeKillSpy,
    });

    await supervisor.start();
    await supervisor.stop();

    expect(sendSpy).toHaveBeenCalledWith({ type: "chorus.shutdown" }, expect.any(Function));
    expect(treeKillSpy).toHaveBeenCalledWith(98765);
    expect(killSpy).not.toHaveBeenCalled();
  });

  it("never probes a requested port before the spawned server binds it", async () => {
    const script = makeTempScript("unbound.mjs", "process.exit(42);");
    const fetchFn = vi.fn<typeof fetch>();
    const supervisor = createServerSupervisor({
      serverEntry: script,
      port: 43210,
      sessionToken: "secret-token",
      webDir: "web",
      dataDir: "data",
      logLevel: "info",
      env: { PATH: process.env.PATH },
      pollIntervalMs: 10,
      fetchFn,
    });

    await expect(supervisor.start()).rejects.toThrow(/code 42/);
    expect(fetchFn).not.toHaveBeenCalled();
    expect(supervisor.port()).toBeNull();
  });
});
