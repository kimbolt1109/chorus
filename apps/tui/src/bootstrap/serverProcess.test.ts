import { PassThrough } from "node:stream";
import type { spawn } from "node:child_process";
import { join, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";

import { findServerEntry, parseLaunchLine, startServer } from "./serverProcess.js";

describe("parseLaunchLine", () => {
  it("reads the port and the token from the line the server prints", () => {
    const parsed = parseLaunchLine(
      "Chorus listening at http://127.0.0.1:41234/#token=abc.def-ghi\n",
    );
    expect(parsed).toEqual({
      serverUrl: "http://127.0.0.1:41234",
      sessionToken: "abc.def-ghi",
      port: 41234,
    });
  });

  it("accepts an IPv6 host and the newer name", () => {
    expect(parseLaunchLine("Uriel listening at http://[::1]:3001/#token=t0ken")).toEqual({
      serverUrl: "http://[::1]:3001",
      sessionToken: "t0ken",
      port: 3001,
    });
  });

  it("ignores every other line", () => {
    expect(parseLaunchLine("info listening { host: '127.0.0.1' }")).toBeNull();
    expect(parseLaunchLine("")).toBeNull();
  });
});

describe("findServerEntry", () => {
  const exists = (paths: string[]) => (path: string) => paths.includes(path);

  it("honours an explicit APP_SERVER_ENTRY", () => {
    const entry = findServerEntry({
      env: { APP_SERVER_ENTRY: "/opt/uriel/server.js" },
      cwd: "/tmp",
      exists: exists(["/opt/uriel/server.js"]),
    });
    expect(entry).toBe("/opt/uriel/server.js");
  });

  it("finds apps/server/dist/index.js by walking up from the working directory", () => {
    const expected = join(resolve("/repo/apps/server"), "dist", "index.js");
    const entry = findServerEntry({
      env: {},
      cwd: join(resolve("/repo/apps/tui"), "src"),
      exists: exists([expected]),
      moduleDir: resolve("/nowhere"),
    });
    expect(entry).toBe(expected);
  });

  it("finds a server bundled beside the client", () => {
    const moduleDir = join(resolve("/repo/apps/tui"), "dist");
    const expected = join(resolve("/repo/apps/server"), "dist", "index.js");
    const bundled = findServerEntry({
      env: {},
      cwd: resolve("/tmp"),
      exists: exists([expected]),
      moduleDir,
    });
    expect(bundled).toBe(expected);
  });

  it("returns null when nothing exists", () => {
    expect(
      findServerEntry({ env: {}, cwd: "/nowhere", exists: () => false, moduleDir: "/nowhere" }),
    ).toBeNull();
  });
});

describe("startServer", () => {
  function fakeSpawn(kind: "ready" | "exit" | "error") {
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const kill = vi.fn();
    const child = {
      stdout,
      stderr,
      kill,
      killed: false,
      once: (event: string, handler: (...args: unknown[]) => void) => {
        if (event === "error" && kind === "error") {
          setImmediate(() => handler(new Error("spawn failed")));
        }
        if (event === "exit" && kind === "exit") {
          setImmediate(() => handler(1, null));
        }
        return child;
      },
      on: () => child,
    };
    const spawnFn = vi.fn(() => child) as unknown as typeof spawn;
    return { spawnFn, stdout, stderr, kill, child };
  }

  it("resolves with the launch line and kills the child on stop", async () => {
    const { spawnFn, stdout, kill } = fakeSpawn("ready");
    const promise = startServer({
      entry: "C:/repo/apps/server/dist/index.js",
      env: {},
      spawnFn,
      timeoutMs: 2_000,
    });
    stdout.write("Chorus listening at http://127.0.0.1:5555/#token=secret-token\n");
    const server = await promise;
    expect(server.serverUrl).toBe("http://127.0.0.1:5555");
    expect(server.sessionToken).toBe("secret-token");
    server.stop();
    expect(kill).toHaveBeenCalled();
  });

  it("fails when the server exits before it is ready", async () => {
    const { spawnFn, stderr } = fakeSpawn("exit");
    stderr.write("boom");
    await expect(startServer({ entry: "x", env: {}, spawnFn, timeoutMs: 2_000 })).rejects.toThrow(
      /exited before it was ready/,
    );
  });

  it("fails when the child cannot be spawned", async () => {
    const { spawnFn } = fakeSpawn("error");
    await expect(startServer({ entry: "x", env: {}, spawnFn })).rejects.toThrow(/spawn failed/);
  });
});
