import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Worker } from "node:worker_threads";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PtyHandle } from "@/domain/terminals/terminalPort.js";
import { createNodePtySpawner } from "@/infrastructure/terminals/nodePtySpawner.js";

import { recordingLogger } from "@tests/support/loggers.js";

vi.setConfig({ testTimeout: 60_000 });

const LINES = Array.from({ length: 500 }, (_, index) => `line-${index + 1};`);

let workDir: string;
const running = new Set<Worker>();
let workersStarted = 0;

function trackWorker(worker: Worker): void {
  workersStarted += 1;
  running.add(worker);
  worker.once("exit", () => running.delete(worker));
}

interface Shell {
  handle: PtyHandle;
  text(): string;
  exited: Promise<number>;
}

function openShell(): Shell {
  const { logger } = recordingLogger();
  const handle = createNodePtySpawner({ env: process.env, logger }).spawn({
    cwd: workDir,
    cols: 120,
    rows: 30,
    shell: "cmd.exe",
  });
  let output = "";
  handle.onData((chunk) => {
    output += chunk;
  });
  const exited = new Promise<number>((resolve) => {
    handle.onExit(({ exitCode }) => resolve(exitCode));
  });
  return { handle, text: () => output, exited };
}

beforeEach(() => {
  workDir = mkdtempSync(join(tmpdir(), "chorus-pty-"));
  writeFileSync(join(workDir, "lines.txt"), LINES.join("\r\n"));
  workersStarted = 0;
  running.clear();
  process.on("worker", trackWorker);
});

afterEach(async () => {
  process.off("worker", trackWorker);
  await Promise.all([...running].map((worker) => worker.terminate()));
  rmSync(workDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe.runIf(process.platform === "win32")("NodePtySpawner with the real node-pty", () => {
  it("ends the reader thread of a shell that exits by itself, after all its output", async () => {
    const shell = openShell();
    shell.handle.write("type lines.txt\r");
    shell.handle.write("exit 3\r");

    expect(await shell.exited).toBe(3);
    expect(LINES.filter((line) => !shell.text().includes(line))).toEqual([]);
    expect(workersStarted).toBe(1);
    await vi.waitFor(() => expect(running.size).toBe(0), { timeout: 10_000, interval: 50 });
  });

  it("ends the reader thread of a shell that is closed", async () => {
    const shell = openShell();
    await vi.waitFor(() => expect(shell.text()).toContain(">"), { timeout: 20_000, interval: 50 });
    shell.handle.kill();
    expect(workersStarted).toBe(1);
    await vi.waitFor(() => expect(running.size).toBe(0), { timeout: 10_000, interval: 50 });
  });
});
