import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { IDisposable, IPty, IPtyForkOptions, IWindowsPtyForkOptions } from "node-pty";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { recordingLogger } from "@tests/support/loggers.js";

import {
  buildPtyEnv,
  createNodePtySpawner,
  NodePtySpawner,
  resolveShell,
} from "./nodePtySpawner.js";

let root: string;

function makeDir(name: string, files: string[] = []): string {
  const directory = join(root, name);
  mkdirSync(directory, { recursive: true });
  for (const file of files) writeFileSync(join(directory, file), "");
  return directory;
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "chorus-pty-spawner-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("resolveShell", () => {
  it("uses an explicit shell when provided and adds -NoLogo only for powershell.exe", () => {
    expect(resolveShell("cmd.exe", {}, "win32")).toEqual({ file: "cmd.exe", args: [] });
    expect(resolveShell("powershell.exe", {}, "win32")).toEqual({
      file: "powershell.exe",
      args: ["-NoLogo"],
    });
    expect(
      resolveShell("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\PowerShell.exe", {}, "win32"),
    ).toEqual({
      file: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\PowerShell.exe",
      args: ["-NoLogo"],
    });
    expect(resolveShell("/bin/zsh", {}, "linux")).toEqual({ file: "/bin/zsh", args: [] });
  });

  it("prefers powershell.exe from PATH on win32 with -NoLogo", () => {
    const bin = makeDir("pwsh-bin", ["powershell.exe"]);
    expect(resolveShell(undefined, { Path: bin, COMSPEC: "C:\\cmd.exe" }, "win32")).toEqual({
      file: join(bin, "powershell.exe"),
      args: ["-NoLogo"],
    });
  });

  it("falls back to COMSPEC then cmd.exe on win32 when powershell.exe is not on PATH", () => {
    const emptyBin = makeDir("empty-bin");
    expect(
      resolveShell(undefined, { PATH: emptyBin, ComSpec: "C:\\Windows\\cmd.exe" }, "win32"),
    ).toEqual({
      file: "C:\\Windows\\cmd.exe",
      args: [],
    });
    expect(resolveShell(undefined, { PATH: emptyBin }, "win32")).toEqual({
      file: "cmd.exe",
      args: [],
    });
  });

  it("uses SHELL then /bin/sh on POSIX", () => {
    expect(resolveShell(undefined, { SHELL: "/usr/bin/fish" }, "linux")).toEqual({
      file: "/usr/bin/fish",
      args: [],
    });
    expect(resolveShell(undefined, { SHELL: "" }, "darwin")).toEqual({
      file: "/bin/sh",
      args: [],
    });
    expect(resolveShell(undefined, {}, "linux")).toEqual({
      file: "/bin/sh",
      args: [],
    });
  });
});

describe("buildPtyEnv", () => {
  it("strips undefined values and preserves defined strings", () => {
    expect(buildPtyEnv({ PATH: "/usr/bin", EMPTY: "", UNSET: undefined })).toEqual({
      PATH: "/usr/bin",
      EMPTY: "",
    });
  });
});

describe("NodePtySpawner", () => {
  interface SpawnCall {
    file: string;
    args: string[] | string;
    options: IPtyForkOptions | IWindowsPtyForkOptions;
  }

  function createFakeNodePty(options: { killThrows?: boolean } = {}) {
    const writes: Array<string | Buffer> = [];
    const resizes: Array<{ cols: number; rows: number }> = [];
    let kills = 0;
    let dataDisposed = 0;
    let exitDisposed = 0;
    const dataListeners: Array<(chunk: string) => void> = [];
    const exitListeners: Array<(info: { exitCode: number; signal?: number }) => void> = [];

    const pty = {
      pid: 4242,
      cols: 80,
      rows: 24,
      process: "fake",
      handleFlowControl: false,
      write(data: string | Buffer) {
        writes.push(data);
      },
      resize(cols: number, rows: number) {
        resizes.push({ cols, rows });
      },
      clear() {},
      pause() {},
      resume() {},
      kill() {
        kills += 1;
        if (options.killThrows === true) throw new Error("already exited");
      },
      onData(listener: (chunk: string) => void): IDisposable {
        dataListeners.push(listener);
        return {
          dispose: () => {
            dataDisposed += 1;
          },
        };
      },
      onExit(listener: (info: { exitCode: number; signal?: number }) => void): IDisposable {
        exitListeners.push(listener);
        return {
          dispose: () => {
            exitDisposed += 1;
          },
        };
      },
    } as unknown as IPty;

    return {
      pty,
      writes,
      resizes,
      dataListeners,
      exitListeners,
      get kills() {
        return kills;
      },
      get dataDisposed() {
        return dataDisposed;
      },
      get exitDisposed() {
        return exitDisposed;
      },
    };
  }

  it("spawns with xterm-256color, clean string env, and wraps IPty into PtyHandle", () => {
    const calls: SpawnCall[] = [];
    const fake = createFakeNodePty();
    const { logger } = recordingLogger();
    const spawner = new NodePtySpawner({
      env: { SHELL: "/bin/bash", DROP_ME: undefined, LANG: "C.UTF-8" },
      platform: "linux",
      logger,
      spawn: (file, args, options) => {
        calls.push({ file, args, options });
        return fake.pty;
      },
    });

    const handle = spawner.spawn({ cwd: "/repo", cols: 100, rows: 30 });

    expect(calls).toEqual([
      {
        file: "/bin/bash",
        args: [],
        options: {
          name: "xterm-256color",
          cols: 100,
          rows: 30,
          cwd: "/repo",
          env: { SHELL: "/bin/bash", LANG: "C.UTF-8" },
        },
      },
    ]);
    expect(handle.pid).toBe(4242);

    handle.write("pwd\r");
    handle.resize(120, 40);
    expect(fake.writes).toEqual(["pwd\r"]);
    expect(fake.resizes).toEqual([{ cols: 120, rows: 40 }]);

    const receivedData: string[] = [];
    const receivedExit: Array<{ exitCode: number; signal?: number }> = [];
    const disposeData = handle.onData((chunk) => receivedData.push(chunk));
    const disposeExit = handle.onExit((info) => receivedExit.push(info));

    fake.dataListeners[0]?.("hello");
    fake.exitListeners[0]?.({ exitCode: 0 });
    expect(receivedData).toEqual(["hello"]);
    expect(receivedExit).toEqual([{ exitCode: 0 }]);

    disposeData();
    disposeExit();
    expect(fake.dataDisposed).toBe(1);
    expect(fake.exitDisposed).toBe(1);

    handle.kill();
    handle.kill();
    expect(fake.kills).toBe(1);
  });

  it("catches already-exited errors on kill and logs at debug level", () => {
    const fake = createFakeNodePty({ killThrows: true });
    const { logger, entries } = recordingLogger();
    const spawner = createNodePtySpawner({
      env: {},
      platform: "win32",
      logger,
      spawn: () => fake.pty,
    });

    const handle = spawner.spawn({ cwd: "C:\\", cols: 80, rows: 24, shell: "cmd.exe" });
    expect(() => handle.kill()).not.toThrow();
    expect(entries).toContainEqual(
      expect.objectContaining({
        level: "debug",
        message: "ignoring error while killing pty",
        fields: expect.objectContaining({ pid: 4242 }),
      }),
    );
  });

  /** The private part of node-pty's Windows terminal that the spawner relies on. */
  function withAgent(pty: IPty, exitCode: number | undefined) {
    const agent = {
      exitCode,
      disposed: 0,
      _conoutSocketWorker: {
        dispose() {
          agent.disposed += 1;
        },
      },
    };
    return { agent, pty: Object.assign(pty, { _agent: agent }) };
  }

  function openWindowsShell(pty: IPty) {
    const { logger, entries } = recordingLogger();
    const handle = createNodePtySpawner({
      env: {},
      platform: "win32",
      logger,
      spawn: () => pty,
    }).spawn({ cwd: "C:\\", cols: 80, rows: 24, shell: "cmd.exe" });
    return { handle, warnings: () => entries.filter((entry) => entry.level === "warn") };
  }

  it("releases node-pty's reader thread when a Windows shell exits by itself", () => {
    const fake = createFakeNodePty();
    const { agent, pty } = withAgent(fake.pty, undefined);
    const { warnings } = openWindowsShell(pty);
    expect(agent.disposed).toBe(0);
    for (const listener of fake.exitListeners) listener({ exitCode: 0 });
    expect(agent.disposed).toBe(1);
    expect(warnings()).toEqual([]);
  });

  it("does not stop processes by id once the Windows shell has exited", () => {
    const fake = createFakeNodePty();
    const { agent, pty } = withAgent(fake.pty, 0);
    openWindowsShell(pty).handle.kill();
    expect(fake.kills).toBe(0);
    expect(agent.disposed).toBe(1);
  });

  it("still kills a running Windows shell", () => {
    const fake = createFakeNodePty();
    openWindowsShell(withAgent(fake.pty, undefined).pty).handle.kill();
    expect(fake.kills).toBe(1);
  });

  it("says so, and keeps working, when node-pty no longer looks as expected", () => {
    const fake = createFakeNodePty();
    const { handle, warnings } = openWindowsShell(
      Object.assign(fake.pty, { _agent: { exitCode: undefined } }),
    );
    expect(warnings()).toHaveLength(1);
    handle.kill();
    expect(fake.kills).toBe(1);
  });
});
