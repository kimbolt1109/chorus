import type { spawn, SpawnOptions } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  DataFolderInUse,
  findServerEntry,
  parseStartReport,
  serverDataDir,
  startServer,
} from "./serverProcess.js";

describe("parseStartReport", () => {
  it("reads the port the server reports to whoever started it", () => {
    expect(parseStartReport('{"type":"chorus.ready","port":41234}')).toEqual({
      type: "ready",
      port: 41234,
    });
  });

  it("reads that the data folder is in use, and by whom", () => {
    expect(parseStartReport('{"type":"chorus.waiting"}')).toEqual({ type: "waiting" });
    expect(parseStartReport('{"type":"chorus.inUse","byUriel":true}')).toEqual({
      type: "inUse",
      byUriel: true,
    });
    expect(parseStartReport('{"type":"chorus.inUse"}')).toEqual({ type: "inUse", byUriel: false });
  });

  it("ignores every other line, notifications for the desktop shell included", () => {
    for (const line of [
      "",
      "info listening { host: '127.0.0.1' }",
      '{"type":"chorus.busy","working":2}',
      '{"type":"chorus.notify","id":"1","title":"Done","body":"","route":"/"}',
      '{"type":"chorus.ready","port":0}',
      '{"type":"chorus.ready","port":"80"}',
      "null",
    ]) {
      expect(parseStartReport(line)).toBeNull();
    }
  });
});

describe("findServerEntry", () => {
  const exists = (paths: string[]) => (path: string) => paths.includes(path);

  it("honours an explicit APP_SERVER_ENTRY", () => {
    const entry = findServerEntry({
      env: { APP_SERVER_ENTRY: "/opt/uriel/server.js" },
      exists: exists(["/opt/uriel/server.js"]),
    });
    expect(entry).toBe("/opt/uriel/server.js");
  });

  it("never takes a server from the folder uriel was typed in, or from one above it", () => {
    const asked: string[] = [];
    const entry = findServerEntry({
      env: {},
      moduleDir: join(resolve("/uriel/apps/tui"), "dist"),
      exists: (path) => {
        asked.push(path);
        return false;
      },
    });
    expect(entry).toBeNull();
    expect(asked).toEqual([join(resolve("/uriel/apps/server"), "dist", "index.js")]);
  });

  it("finds the server of its own checkout when it runs from source", () => {
    const expected = join(resolve("/repo/apps/server"), "dist", "index.js");
    const entry = findServerEntry({
      env: {},
      exists: exists([expected]),
      moduleDir: join(resolve("/repo/apps/tui"), "src", "bootstrap"),
    });
    expect(entry).toBe(expected);
  });

  it("finds a server bundled beside the client", () => {
    const moduleDir = join(resolve("/repo/apps/tui"), "dist");
    const expected = join(resolve("/repo/apps/server"), "dist", "index.js");
    const bundled = findServerEntry({
      env: {},
      exists: exists([expected]),
      moduleDir,
    });
    expect(bundled).toBe(expected);
  });

  it("returns null when nothing exists", () => {
    expect(findServerEntry({ env: {}, exists: () => false, moduleDir: "/nowhere" })).toBeNull();
  });
});

describe("serverDataDir", () => {
  it("is the folder the server would pick by itself", () => {
    expect(serverDataDir({ APPDATA: "C:\\Users\\me\\AppData\\Roaming" }, "win32")).toBe(
      join("C:\\Users\\me\\AppData\\Roaming", "chorus"),
    );
    expect(serverDataDir({}, "linux")).toMatch(/[\\/]\.chorus$/);
  });

  it("is the folder APP_DATA_DIR names", () => {
    expect(serverDataDir({ APP_DATA_DIR: resolve("/data/uriel"), APPDATA: "x" }, "win32")).toBe(
      resolve("/data/uriel"),
    );
  });
});

describe("startServer", () => {
  let root = "";
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "uriel-start-"));
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  const READY = '{"type":"chorus.ready","port":5555}\n';

  function fakeServer() {
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      pid: 4242,
    });
    let received = "";
    child.stdin.on("data", (chunk: Buffer) => {
      received += chunk.toString("utf8");
    });
    const spawnFn = vi.fn<(command: string, args: string[], options: SpawnOptions) => typeof child>(
      () => child,
    );
    const killTreeFn = vi.fn<(pid: number) => Promise<void>>(async () => {});
    const options = {
      entry: "C:/repo/apps/server/dist/index.js",
      env: {
        SystemRoot: "C:\\Windows",
        APP_DATA_DIR: join(root, "data"),
        APP_URIEL_URL: "http://x",
        APP_SESSION_TOKEN: "old",
      } as NodeJS.ProcessEnv,
      spawnFn: spawnFn as unknown as typeof spawn,
      killTreeFn,
      timeoutMs: 2_000,
      stopGraceMs: 60,
    };
    return { child, spawnFn, killTreeFn, options, received: () => received };
  }

  async function started() {
    const fake = fakeServer();
    const starting = startServer(fake.options);
    fake.child.stdout.write(READY);
    return { ...fake, server: await starting };
  }

  it("starts the server the way the desktop shell does and connects with its own token", async () => {
    const { server, spawnFn } = await started();
    const env = spawnFn.mock.calls[0]?.[2].env;
    expect(server.serverUrl).toBe("http://127.0.0.1:5555");
    expect(server.port).toBe(5555);
    expect(server.sessionToken.length).toBeGreaterThanOrEqual(32);
    expect(env).toMatchObject({
      APP_HOST: "127.0.0.1",
      APP_PORT: "0",
      APP_SHELL_STDIO: "1",
      APP_SESSION_TOKEN: server.sessionToken,
    });
    expect(env).not.toHaveProperty("APP_URIEL_URL");
  });

  it("runs the server in its data folder, never in the folder uriel was typed in", async () => {
    const { child, spawnFn, options } = fakeServer();
    const starting = startServer({
      ...options,
      env: { ...options.env, APP_DATA_DIR: "own/data", APP_WEB_DIR: "web", APP_HOME_DIR: "" },
      startDir: root,
    });
    child.stdout.write(READY);
    await starting;
    const spawnOptions = spawnFn.mock.calls[0]?.[2];
    expect(spawnOptions?.cwd).toBe(join(root, "own", "data"));
    expect(existsSync(join(root, "own", "data"))).toBe(true);
    // The server would read these against its new folder, so they are spelled out.
    expect(spawnOptions?.env).toMatchObject({
      APP_DATA_DIR: join(root, "own", "data"),
      APP_WEB_DIR: join(root, "web"),
      APP_HOME_DIR: "",
    });
  });

  it("puts a hidden cmd between itself and the server on Windows, and never detaches there", async () => {
    const { child, spawnFn, options } = fakeServer();
    const starting = startServer({ ...options, platform: "win32" });
    child.stdout.write(READY);
    await starting;
    const [command, args, spawnOptions] = spawnFn.mock.calls[0] ?? [];
    expect(command).toBe("C:\\Windows\\System32\\cmd.exe");
    expect(args?.at(-1)).toBe(`""${process.execPath}" "${options.entry}""`);
    expect(spawnOptions).toMatchObject({ windowsHide: true, windowsVerbatimArguments: true });
    expect(spawnOptions?.detached).not.toBe(true);
  });

  it("asks the server to shut down, waits for it, and kills nothing", async () => {
    const { server, child, killTreeFn, received } = await started();
    let isStopped = false;
    const stopping = server.stop().then((result) => {
      isStopped = true;
      return result;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(received()).toBe('{"type":"chorus.shutdown"}\n');
    expect(isStopped).toBe(false);
    child.emit("exit", 0, null);
    await expect(stopping).resolves.toBe(true);
    expect(killTreeFn).not.toHaveBeenCalled();
  });

  it("ends the whole tree when the server does not stop in time", async () => {
    const { server, child, killTreeFn } = await started();
    killTreeFn.mockImplementation(async () => {
      child.emit("exit", 1, null);
    });
    await expect(server.stop()).resolves.toBe(true);
    expect(killTreeFn).toHaveBeenCalledExactlyOnceWith(4242);
  });

  it("ends the whole tree at once on Ctrl+C while it waits", async () => {
    const { child, options, killTreeFn } = fakeServer();
    const starting = startServer({ ...options, stopGraceMs: 60_000 });
    child.stdout.write(READY);
    const server = await starting;
    killTreeFn.mockImplementation(async () => {
      child.emit("exit", 1, null);
    });
    const before = process.listenerCount("SIGINT");
    const stopping = server.stop();
    process.emit("SIGINT");
    await expect(stopping).resolves.toBe(true);
    expect(process.listenerCount("SIGINT")).toBe(before);
  });

  it("stops once, however often it is asked", async () => {
    const { server, child, received } = await started();
    const both = Promise.all([server.stop(), server.stop()]);
    child.emit("exit", 0, null);
    await expect(both).resolves.toEqual([true, true]);
    expect(received()).toBe('{"type":"chorus.shutdown"}\n');
  });

  it("prints nothing of what the server says to the desktop shell", async () => {
    const write = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    try {
      const { child } = await started();
      child.stdout.write('{"type":"chorus.notify","id":"1","title":"T","body":"","route":"/"}\n');
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(write).not.toHaveBeenCalled();
      expect(child.stdout.readableLength).toBe(0);
    } finally {
      write.mockRestore();
    }
  });

  it("tells when the server ended by itself, and not when it was asked to", async () => {
    const crashed = await started();
    const lost = vi.fn();
    crashed.server.onLost(lost);
    crashed.child.stderr.write("error disk full\n");
    await new Promise((resolve) => setTimeout(resolve, 5));
    crashed.child.emit("exit", 1, null);
    await vi.waitFor(() => expect(lost).toHaveBeenCalledOnce());
    expect(lost.mock.calls[0]?.[0]).toBe("exit code 1\nerror disk full");

    const asked = await started();
    const silent = vi.fn();
    asked.server.onLost(silent);
    const stopping = asked.server.stop();
    asked.child.emit("exit", 0, null);
    await stopping;
    expect(silent).not.toHaveBeenCalled();
  });

  it("fails with the server's last words when it exits before it is ready", async () => {
    const { child, options, killTreeFn } = fakeServer();
    const starting = startServer(options);
    child.stderr.write("boom");
    child.emit("exit", 1, null);
    await expect(starting).rejects.toThrow(/exited before it was ready \(exit code 1\)[\s\S]*boom/);
    // Its process id is free again and may already belong to another program.
    expect(killTreeFn).not.toHaveBeenCalled();
  });

  it("says when it waits for the data folder, and who has it when it gives up", async () => {
    const { child, options } = fakeServer();
    const onWaiting = vi.fn();
    const starting = startServer({ ...options, onWaiting });
    child.stdout.write('{"type":"chorus.waiting"}\n{"type":"chorus.inUse","byUriel":false}\n');
    child.stderr.write("a warning\nAn older Uriel has it open; close it and try again.\n");
    await vi.waitFor(() => expect(onWaiting).toHaveBeenCalledOnce());
    child.emit("exit", 1, null);
    const error: unknown = await starting.catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(DataFolderInUse);
    expect(error).toMatchObject({
      message: "An older Uriel has it open; close it and try again.",
      byUriel: false,
    });
  });

  it("fails and ends the tree when the server is never ready", async () => {
    const { options, killTreeFn } = fakeServer();
    await expect(startServer({ ...options, timeoutMs: 30 })).rejects.toThrow(/within 30 ms/);
    expect(killTreeFn).toHaveBeenCalledExactlyOnceWith(4242);
  });

  it("fails when the child cannot be spawned", async () => {
    const { child, options } = fakeServer();
    const starting = startServer(options);
    child.emit("error", new Error("spawn failed"));
    await expect(starting).rejects.toThrow(/spawn failed/);
  });
});
