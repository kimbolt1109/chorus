import { copyFileSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ProviderError } from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  killTree,
  spawnCli,
  type CliProcess,
  type SpawnCliOptions,
} from "@/infrastructure/process/cliProcess.js";

import { builtLauncher } from "@tests/support/launcher.js";
import { nodeScript } from "@tests/support/nodeScript.js";

vi.setConfig({ testTimeout: 30_000 });

const ECHO_LINES = `
process.stdin.setEncoding('utf8');
let buffer = '';
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let index;
  while ((index = buffer.indexOf('\\n')) >= 0) {
    process.stdout.write('echo:' + buffer.slice(0, index) + '\\n');
    buffer = buffer.slice(index + 1);
  }
});
process.stdin.on('end', () => process.exit(0));
`;

const IDLE = "setInterval(() => {}, 1000);";

const SPAWN_GRANDCHILD = `
const { spawn } = require('node:child_process');
const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', detached: process.platform === 'win32' });
process.stdout.write(grandchild.pid + '\\n');
setInterval(() => {}, 1000);
`;

let workDir: string;
let launcher: string | null = null;
const started: CliProcess[] = [];

function start(source: string, overrides: Partial<SpawnCliOptions> = {}): CliProcess {
  const proc = spawnCli({ ...nodeScript(source), cwd: workDir, env: {}, ...overrides }, launcher);
  started.push(proc);
  return proc;
}

/**
 * What must hold whether the CLI is started directly or through the launcher. Where the launcher
 * was not built, its half is listed as skipped.
 */
function describeBothStarts(name: string, body: (launcherPath: string | null) => void): void {
  describe(`${name}, started directly`, () => body(null));
  describe.skipIf(builtLauncher === null)(`${name}, started through the launcher`, () =>
    body(builtLauncher),
  );
}

async function collect(source: AsyncIterable<string>): Promise<string[]> {
  const values: string[] = [];
  for await (const value of source) values.push(value);
  return values;
}

async function firstLine(proc: CliProcess): Promise<string | undefined> {
  for await (const line of proc.lines) return line;
  return undefined;
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitUntil(condition: () => boolean, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => null,
    (error: unknown) => error,
  );
}

beforeEach(() => {
  workDir = mkdtempSync(join(tmpdir(), "chorus-cli-"));
});

afterEach(async () => {
  for (const proc of started.splice(0)) {
    if (proc.pid > 0 && isAlive(proc.pid)) await killTree(proc.pid);
  }
  // A process that was just killed may hold its folder for a moment longer.
  await rm(workDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  launcher = null;
});

describeBothStarts("spawnCli", (launcherPath) => {
  beforeEach(() => {
    launcher = launcherPath;
  });

  it("echoes a written line back on stdout and exits 0 once stdin closes", async () => {
    const proc = start(ECHO_LINES);
    expect(proc.pid).toBeGreaterThan(0);
    proc.write("hello");
    proc.write("world");
    proc.closeStdin();
    expect(await collect(proc.lines)).toEqual(["echo:hello", "echo:world"]);
    expect(await proc.exited).toEqual({ code: 0, signal: null });
  });

  it("joins a line that arrives split across chunks", async () => {
    const proc = start(`
      const parts = ['ab', 'cd\\nef', '\\ngh'];
      let index = 0;
      const next = () => {
        if (index >= parts.length) return;
        process.stdout.write(parts[index++]);
        setTimeout(next, 60);
      };
      next();
    `);
    expect(await collect(proc.lines)).toEqual(["abcd", "ef", "gh"]);
  });

  it("joins a line that spans many chunks", async () => {
    const proc = start("process.stdout.write('x'.repeat(3_000_000) + '\\r\\nshort\\n');");
    const lines = await collect(proc.lines);
    expect(lines.map((line) => line.length)).toEqual([3_000_000, 5]);
    expect(lines[0] === "x".repeat(3_000_000)).toBe(true);
  });

  it("keeps a multi-byte character intact when its bytes arrive in separate chunks", async () => {
    const proc = start(`
      process.stdout.write(Buffer.from([0xc3]));
      setTimeout(() => process.stdout.write(Buffer.from([0xa9, 0x0a])), 80);
    `);
    expect(await collect(proc.lines)).toEqual(["é"]);
  });

  it("removes the trailing carriage return from CRLF lines", async () => {
    const proc = start("process.stdout.write('one\\r\\ntwo\\r\\n\\r\\nthree');");
    expect(await collect(proc.lines)).toEqual(["one", "two", "", "three"]);
  });

  it("passes the environment through minus undefined values and removed keys", async () => {
    const proc = start(
      `process.stdout.write(JSON.stringify({
        keep: process.env.CHORUS_TEST_KEEP ?? null,
        drop: process.env.CHORUS_TEST_DROP ?? null,
        unset: process.env.CHORUS_TEST_UNSET ?? null,
      }) + '\\n');`,
      {
        env: { CHORUS_TEST_KEEP: "1", CHORUS_TEST_DROP: "2", CHORUS_TEST_UNSET: undefined },
        removeEnv: (key) => key.endsWith("_DROP"),
      },
    );
    const [line] = await collect(proc.lines);
    expect(JSON.parse(line ?? "null")).toEqual({ keep: "1", drop: null, unset: null });
  });

  it("starts the process in the requested working directory", async () => {
    const proc = start("process.stdout.write(process.cwd() + '\\n');");
    const [line] = await collect(proc.lines);
    expect(realpathSync(line ?? "")).toBe(realpathSync(workDir));
  });

  it("passes every argument on unchanged", async () => {
    const args = [
      "a b",
      'q"uo"te',
      "back\\slash\\",
      'end \\\\"x',
      "한글 😀",
      "",
      "%PATH% ^ & | < >",
      "-x",
    ];
    const script = nodeScript(
      "process.stdout.write(JSON.stringify(process.argv.slice(1)) + '\\n');",
    );
    const proc = start("", { command: script.command, args: [...script.args, "--", ...args] });
    const [line] = await collect(proc.lines);
    expect(JSON.parse(line ?? "null")).toEqual(args);
  });

  it("hands the process the three standard streams and no other", async () => {
    const proc = start(`
      const open = [0, 1, 2, 3, 4].filter((fd) => {
        try { return require('node:fs').fstatSync(fd) !== undefined; } catch { return false; }
      });
      process.stdout.write(JSON.stringify(open) + '\\n');
    `);
    expect(await collect(proc.lines)).toEqual(["[0,1,2]"]);
  });

  it("reports the exit code of a process that fails", async () => {
    const proc = start("process.exit(7);");
    expect(await proc.exited).toEqual({ code: 7, signal: null });
    expect(await collect(proc.lines)).toEqual([]);
  });

  it("rejects exited with a transport error when the executable is missing", async () => {
    const missing = join(workDir, "no-such-cli.exe");
    const proc = spawnCli({ command: missing, args: [], cwd: workDir, env: {} }, launcher);
    started.push(proc);
    expect(proc.pid).toBe(-1);
    const error = await rejection(proc.exited);
    expect(error).toBeInstanceOf(ProviderError);
    expect(error).toMatchObject({
      failure: {
        class: "transport_error",
        retryable: false,
        message: `could not start ${missing}: ENOENT`,
      },
    });
    expect(await collect(proc.lines)).toEqual([]);
  });

  it.runIf(process.platform === "win32")(
    "rejects exited with a transport error when Windows refuses a script shim",
    async () => {
      const shim = join(workDir, "tool.cmd");
      writeFileSync(shim, "@echo off\r\n");
      const proc = spawnCli({ command: shim, args: [], cwd: workDir, env: {} }, launcher);
      expect(proc.pid).toBe(-1);
      expect(await rejection(proc.exited)).toMatchObject({
        failure: {
          class: "transport_error",
          retryable: false,
          message: `could not start ${shim}: EINVAL`,
        },
      });
    },
  );

  it.runIf(process.platform === "win32")(
    "rejects exited, and does not throw, when the file cannot even be looked at",
    async () => {
      const command = join(workDir, "a\\".repeat(17_000), "python.exe");
      const proc = spawnCli({ command, args: [], cwd: workDir, env: {} }, launcher);
      expect(proc.pid).toBe(-1);
      expect(await rejection(proc.exited)).toMatchObject({
        failure: { class: "transport_error", message: `could not start ${command}: ENOENT` },
      });
    },
  );

  it("throws a transport error when writing after the process failed to start", async () => {
    const proc = spawnCli(
      { command: join(workDir, "none.exe"), args: [], cwd: workDir, env: {} },
      launcher,
    );
    await rejection(proc.exited);
    expect(() => proc.write("x")).toThrow(ProviderError);
    expect(await proc.terminate()).toEqual({ code: null, signal: null });
  });

  it("throws a transport error when writing after stdin was closed", async () => {
    const proc = start(ECHO_LINES);
    proc.closeStdin();
    proc.closeStdin();
    let error: unknown;
    try {
      proc.write("late");
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ProviderError);
    expect(error).toMatchObject({ failure: { class: "transport_error", retryable: false } });
    await proc.exited;
  });

  it("throws a transport error when writing after the process exited", async () => {
    const proc = start("process.exit(0);");
    await proc.exited;
    expect(() => proc.write("late")).toThrow(ProviderError);
  });

  it("keeps only the last stderrTailBytes bytes of stderr", async () => {
    const proc = start("process.stderr.write('x'.repeat(5000) + 'END');", { stderrTailBytes: 100 });
    await proc.exited;
    const tail = proc.stderrTail();
    expect(tail).toHaveLength(100);
    expect(tail.endsWith("xxEND")).toBe(true);
  });

  it("drops a partial multi-byte character at the start of the stderr tail", async () => {
    const proc = start("process.stderr.write('\\u00e9'.repeat(50));", { stderrTailBytes: 99 });
    await proc.exited;
    expect(proc.stderrTail()).toBe("é".repeat(49));
  });

  it("returns everything written to stderr when it fits the default tail", async () => {
    const proc = start("process.stderr.write('warning: one\\n'); process.stderr.write('two\\n');");
    await proc.exited;
    expect(proc.stderrTail()).toBe("warning: one\ntwo\n");
  });
});

describeBothStarts("terminate", (launcherPath) => {
  beforeEach(() => {
    launcher = launcherPath;
  });

  it("returns the exit without killing when the process leaves on stdin close", async () => {
    const proc = start(ECHO_LINES);
    const began = Date.now();
    expect(await proc.terminate(5000)).toEqual({ code: 0, signal: null });
    expect(Date.now() - began).toBeLessThan(4000);
  });

  it("kills a process that ignores stdin close once the grace period passes", async () => {
    const proc = start(IDLE);
    const exit = await proc.terminate(200);
    expect(exit.code !== 0 || exit.signal !== null).toBe(true);
    await waitUntil(() => !isAlive(proc.pid));
    expect(() => process.kill(proc.pid, 0)).toThrow();
  });

  it("kills a grandchild started by the process", async () => {
    const proc = start(SPAWN_GRANDCHILD);
    const grandchildPid = Number(await firstLine(proc));
    expect(Number.isInteger(grandchildPid) && grandchildPid > 0).toBe(true);
    try {
      expect(isAlive(grandchildPid)).toBe(true);
      await proc.terminate(200);
      await waitUntil(() => !isAlive(grandchildPid));
      expect(() => process.kill(grandchildPid, 0)).toThrow();
    } finally {
      if (isAlive(grandchildPid)) await killTree(grandchildPid);
    }
  });
});

describe("killTree", () => {
  it("ends a running process", async () => {
    const proc = start(IDLE);
    await killTree(proc.pid);
    const exit = await proc.exited;
    expect(exit.code !== 0 || exit.signal !== null).toBe(true);
  });

  it.runIf(process.platform === "win32")(
    "ends it with the taskkill of Windows, not with one found first on PATH",
    async () => {
      const system32 = join(process.env.SystemRoot ?? "C:\\Windows", "System32");
      // A harmless Windows program that cannot end a process.
      copyFileSync(join(system32, "hostname.exe"), join(workDir, "taskkill.exe"));
      const proc = start(IDLE);
      vi.stubEnv("PATH", `${workDir};${process.env.PATH ?? ""}`);
      try {
        await killTree(proc.pid);
      } finally {
        vi.unstubAllEnvs();
      }
      expect(isAlive(proc.pid)).toBe(false);
    },
  );

  it("resolves for a process that already exited", async () => {
    const proc = start("process.exit(0);");
    await proc.exited;
    await expect(killTree(proc.pid)).resolves.toBeUndefined();
  });

  it("does nothing for a pid that cannot name a process", async () => {
    await expect(killTree(-1)).resolves.toBeUndefined();
    await expect(killTree(0)).resolves.toBeUndefined();
    await expect(killTree(Number.NaN)).resolves.toBeUndefined();
  });
});
