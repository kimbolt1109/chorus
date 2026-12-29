import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

import { ProviderError } from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createCheckCommandRunner } from "@/infrastructure/process/checkCommandRunner.js";
import { killTree, spawnCli } from "@/infrastructure/process/cliProcess.js";
import { launcherStart } from "@/infrastructure/process/jobLauncher.js";

import { builtLauncher } from "@tests/support/launcher.js";
import { nodeScript } from "@tests/support/nodeScript.js";

vi.setConfig({ testTimeout: 30_000 });

/** Starts a helper that no longer hangs on its parent, prints its id, then does `next`. */
function leavesHelper(next: string): string {
  return `
    const { spawn } = require('node:child_process');
    const helper = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', detached: true });
    helper.unref();
    process.stdout.write(helper.pid + '\\n');
    ${next}
  `;
}

/** The same, but the helper's own parent is gone, so nothing leads from the program to it. */
function leavesOrphan(next: string): string {
  return `
    const { execFileSync } = require('node:child_process');
    const orphan = execFileSync(process.execPath, ['-e', ${JSON.stringify(leavesHelper(""))}], { encoding: 'utf8' });
    process.stdout.write(orphan);
    ${next}
  `;
}

const CRASH = "process.exit(9);";
const CRASH_ON_INPUT = "process.stdin.once('data', () => process.exit(9));";
const CRASH_AFTER_OUTPUT_ENDS = `process.stdin.once('data', () => {
  require('node:fs').closeSync(1);
  setTimeout(() => process.exit(9), 500);
});`;
/** What Claude Code does at the end of its input when its last turn was interrupted or failed. */
const FAIL_AT_EOF = "process.stdin.resume().on('end', () => process.exit(1));";
const WAIT_FOR_EOF = "process.stdin.resume().on('end', () => process.exit(0));";
const IGNORE_EOF = "setInterval(() => {}, 1000);";

let workDir: string;
const helpers: number[] = [];

/** Runs `program` in a server of its own, the way spawnCli does, and does `then` in that server. */
function startServer(program: { command: string; args: string[] }, then: string) {
  const launched = launcherStart(program, builtLauncher);
  const server = spawn(
    process.execPath,
    [
      "-e",
      `const [file, argv0, ...args] = JSON.parse(process.argv[1]);
       const child = require('node:child_process').spawn(file, args, { argv0, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
       process.stdout.write(child.pid + '\\n');
       child.stdout.pipe(process.stdout);
       ${then}`,
      JSON.stringify([launched?.file, launched?.argv0, ...(launched?.args ?? [])]),
    ],
    { cwd: workDir, stdio: ["pipe", "pipe", "inherit"], windowsHide: true },
  );
  const lines = createInterface({ input: server.stdout })[Symbol.asyncIterator]();
  const nextPid = async (): Promise<number> => {
    const pid = Number((await lines.next()).value);
    helpers.push(pid);
    return pid;
  };
  return { server, nextPid };
}

function start(source: string) {
  return spawnCli({ ...nodeScript(source), cwd: workDir, env: {} }, builtLauncher);
}

async function helperOf(lines: AsyncIterable<string>): Promise<number> {
  for await (const line of lines) {
    const pid = Number(line);
    helpers.push(pid);
    return pid;
  }
  throw new Error("the program printed no helper id");
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Windows ends a job's processes at once, so half a second is enough to see one go. */
async function expectToStay(pid: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(isAlive(pid)).toBe(true);
}

async function expectGone(pid: number): Promise<void> {
  await vi.waitFor(() => expect(isAlive(pid)).toBe(false), { timeout: 5000, interval: 25 });
}

beforeEach(() => {
  workDir = mkdtempSync(join(tmpdir(), "chorus-launcher-"));
});

afterEach(async () => {
  for (const pid of helpers.splice(0)) if (isAlive(pid)) await killTree(pid);
  // A process that was just killed may hold its folder for a moment longer.
  await rm(workDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe.runIf(builtLauncher !== null)("a CLI started through the launcher", () => {
  it("takes its helpers with it when it dies by itself", async () => {
    const proc = start(leavesHelper(CRASH));
    const helper = await helperOf(proc.lines);
    expect(await proc.exited).toEqual({ code: 9, signal: null });
    await expectGone(helper);
  });

  it("takes its helpers with it when it has to be killed", async () => {
    const proc = start(leavesHelper(IGNORE_EOF));
    const helper = await helperOf(proc.lines);
    await proc.terminate(200);
    await expectGone(helper);
  });

  it("leaves a process that was meant to stay when it ends in order", async () => {
    const proc = start(leavesHelper(WAIT_FOR_EOF));
    const helper = await helperOf(proc.lines);
    expect(await proc.terminate()).toEqual({ code: 0, signal: null });
    await expectToStay(helper);
  });

  it("leaves it too when a session that is asked to end does so with a failure code", async () => {
    const proc = start(leavesHelper(FAIL_AT_EOF));
    const helper = await helperOf(proc.lines);
    proc.write("a prompt");
    expect(await proc.terminate()).toEqual({ code: 1, signal: null });
    await expectToStay(helper);
  });

  it("clears what a session leaves that dies before anyone asked it to end", async () => {
    const proc = start(leavesHelper(CRASH_ON_INPUT));
    const helper = await helperOf(proc.lines);
    proc.write("a prompt");
    expect(await proc.exited).toEqual({ code: 9, signal: null });
    await expectGone(helper);
  });

  it("clears what a dying session leaves although its adapter then closes its input", async () => {
    const proc = start(leavesHelper(CRASH_AFTER_OUTPUT_ENDS));
    const output: string[] = [];
    proc.write("a prompt");
    for await (const line of proc.lines) output.push(line);
    const helper = Number(output[0]);
    helpers.push(helper);
    expect(await proc.terminate()).toEqual({ code: 9, signal: null });
    await expectGone(helper);
  });

  it("clears what a session leaves that was asked to end and had to be killed", async () => {
    const proc = start(leavesOrphan(IGNORE_EOF));
    const helper = await helperOf(proc.lines);
    proc.write("a prompt");
    await proc.terminate(200);
    await expectGone(helper);
  });

  it("leaves a process that was meant to stay when the server ends later", async () => {
    const { server, nextPid } = startServer(
      nodeScript(leavesHelper("process.exit(0);")),
      "child.on('close', () => process.exit(0));",
    );
    const ended = once(server, "exit");
    const launcherPid = await nextPid();
    const helper = await nextPid();
    await ended;
    expect(isAlive(launcherPid)).toBe(false);
    await expectToStay(helper);
  });

  it("ends with its helpers when the server is killed", async () => {
    const { server, nextPid } = startServer(nodeScript(leavesOrphan(IGNORE_EOF)), "");
    const launcherPid = await nextPid();
    const helper = await nextPid();
    expect(isAlive(launcherPid) && isAlive(helper)).toBe(true);

    server.kill();
    await once(server, "exit");
    await expectGone(launcherPid);
    await expectGone(helper);
  });

  it("reports a file that is not a program as the failed start a direct start reports", async () => {
    const command = join(workDir, "broken.exe");
    writeFileSync(command, "");
    const options = { command, args: [], cwd: workDir, env: {} };
    const failure = {
      class: "transport_error",
      retryable: false,
      message: `could not start ${command}: EFTYPE`,
    };
    for (const launcher of [null, builtLauncher]) {
      const proc = spawnCli(options, launcher);
      const error: unknown = await proc.exited.catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(ProviderError);
      expect(error).toMatchObject({ failure });
      expect(proc.pid).toBe(-1);
      expect(await proc.terminate()).toEqual({ code: null, signal: null });
    }
  });

  it("starts the CLI directly when the launcher itself cannot be started", async () => {
    const launcher = join(workDir, "uriel-launcher.exe");
    writeFileSync(launcher, "");
    const proc = spawnCli({ ...nodeScript("process.exit(4);"), cwd: workDir, env: {} }, launcher);
    expect(await proc.exited).toEqual({ code: 4, signal: null });
  });
});

describe.runIf(builtLauncher !== null)("a check command run through the launcher", () => {
  async function check(source: string) {
    writeFileSync(join(workDir, "check.cjs"), source);
    const runner = createCheckCommandRunner({ env: process.env, launcherPath: builtLauncher });
    const result = await runner.run(workDir, `"${process.execPath}" check.cjs`);
    const helper = Number(/^\d+/.exec(result.tail)?.[0]);
    helpers.push(helper);
    return { result, helper };
  }

  it("stops what a failed check left running", async () => {
    const { result, helper } = await check(leavesHelper("process.exit(3);"));
    expect(result).toMatchObject({ passed: false, exitCode: 3 });
    await expectGone(helper);
  });

  it("leaves what a passed command started in the background", async () => {
    const { result, helper } = await check(leavesHelper("process.exit(0);"));
    expect(result).toMatchObject({ passed: true, exitCode: 0 });
    await expectToStay(helper);
  });
});
