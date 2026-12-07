import { ConflictError, NotFoundError, ValidationError } from "@chorus/core";
import { describe, expect, it } from "vitest";

import {
  LiveOutputHub,
  type LiveOutputEndReason,
  type LiveOutputSink,
  terminalKey,
} from "@/domain/streams/liveOutput.js";
import { recordingLogger } from "@tests/support/loggers.js";

import type { PtyHandle, PtySpawner, SpawnPtyOptions } from "./terminalPort.js";
import { createTerminalService, TerminalService } from "./terminalService.js";

interface RecordedSink extends LiveOutputSink {
  writes: Array<{ mode: "replace" | "append"; text: string }>;
  ended: LiveOutputEndReason[];
}

function createRecordingSink(): RecordedSink {
  const writes: RecordedSink["writes"] = [];
  const ended: LiveOutputEndReason[] = [];
  return {
    writes,
    ended,
    write: (mode, text) => writes.push({ mode, text }),
    end: (reason) => ended.push(reason),
  };
}

class FakePty implements PtyHandle {
  readonly writes: string[] = [];
  readonly resizes: Array<{ cols: number; rows: number }> = [];
  killed = 0;
  dataDisposed = 0;
  exitDisposed = 0;
  killError: Error | null = null;

  private readonly dataListeners = new Set<(chunk: string) => void>();
  private readonly exitListeners = new Set<(info: { exitCode: number; signal?: number }) => void>();

  constructor(
    readonly pid: number,
    readonly options: SpawnPtyOptions,
  ) {}

  write(data: string): void {
    this.writes.push(data);
  }

  resize(cols: number, rows: number): void {
    this.resizes.push({ cols, rows });
  }

  kill(): void {
    this.killed += 1;
    if (this.killError !== null) throw this.killError;
  }

  onData(listener: (chunk: string) => void): () => void {
    this.dataListeners.add(listener);
    return () => {
      this.dataDisposed += 1;
      this.dataListeners.delete(listener);
    };
  }

  onExit(listener: (info: { exitCode: number; signal?: number }) => void): () => void {
    this.exitListeners.add(listener);
    return () => {
      this.exitDisposed += 1;
      this.exitListeners.delete(listener);
    };
  }

  emitData(chunk: string): void {
    for (const listener of [...this.dataListeners]) listener(chunk);
  }

  emitExit(exitCode: number, signal?: number): void {
    for (const listener of [...this.exitListeners]) {
      listener(signal === undefined ? { exitCode } : { exitCode, signal });
    }
  }
}

class FakePtySpawner implements PtySpawner {
  readonly spawned: FakePty[] = [];
  private nextPid = 1000;

  spawn(options: SpawnPtyOptions): PtyHandle {
    const pty = new FakePty(this.nextPid++, options);
    this.spawned.push(pty);
    return pty;
  }
}

function createHarness(options: { defaultShell?: string; maxTerminals?: number } = {}) {
  const spawner = new FakePtySpawner();
  const liveOutput = new LiveOutputHub();
  const { logger, entries } = recordingLogger();
  const cwdCalls: Array<{ projectId: string | null; threadId?: string }> = [];
  let seq = 0;
  const service = new TerminalService({
    spawner,
    liveOutput,
    resolveCwd: (projectId, threadId) => {
      cwdCalls.push(threadId === undefined ? { projectId } : { projectId, threadId });
      return threadId === undefined ? `/workspace/${projectId}` : `/worktrees/${threadId}`;
    },
    newId: () => `term-${++seq}`,
    logger,
    defaultShell: options.defaultShell,
    maxTerminals: options.maxTerminals,
  });
  return { spawner, liveOutput, logger, entries, cwdCalls, service };
}

describe("TerminalService", () => {
  it("opens a PTY in the resolved cwd and opens the LiveOutputHub channel immediately", async () => {
    const { service, spawner, liveOutput, cwdCalls } = createHarness({ defaultShell: "/bin/zsh" });

    const { terminalId } = await service.open({
      projectId: "proj-1",
      threadId: "thread-2",
      cols: 120,
      rows: 40,
    });

    expect(terminalId).toBe("term-1");
    expect(cwdCalls).toEqual([{ projectId: "proj-1", threadId: "thread-2" }]);
    expect(spawner.spawned).toHaveLength(1);
    expect(spawner.spawned[0]?.options).toEqual({
      cwd: "/worktrees/thread-2",
      cols: 120,
      rows: 40,
      shell: "/bin/zsh",
    });

    const key = terminalKey(terminalId);
    expect(liveOutput.isOpen(key)).toBe(true);

    const earlySink = createRecordingSink();
    liveOutput.subscribe(key, earlySink);
    expect(earlySink.writes).toEqual([{ mode: "replace", text: "" }]);
    expect(earlySink.ended).toEqual([]);
  });

  it("streams PTY output into LiveOutputHub and gives late subscribers the scrollback as replace", async () => {
    const { service, spawner, liveOutput } = createHarness();
    const { terminalId } = await service.open({ projectId: "proj-1", cols: 80, rows: 24 });
    const pty = spawner.spawned[0]!;
    const key = terminalKey(terminalId);

    const earlySink = createRecordingSink();
    liveOutput.subscribe(key, earlySink);

    pty.emitData("hello ");
    pty.emitData("world\r\n");

    const lateSink = createRecordingSink();
    liveOutput.subscribe(key, lateSink);

    pty.emitData("next\r\n");

    expect(earlySink.writes).toEqual([
      { mode: "replace", text: "" },
      { mode: "append", text: "hello " },
      { mode: "append", text: "world\r\n" },
      { mode: "append", text: "next\r\n" },
    ]);
    expect(lateSink.writes).toEqual([
      { mode: "replace", text: "hello world\r\n" },
      { mode: "append", text: "next\r\n" },
    ]);
  });

  it("forwards input and resize to the open PTY", async () => {
    const { service, spawner } = createHarness();
    const { terminalId } = await service.open({ projectId: "proj-1", cols: 80, rows: 24 });
    const pty = spawner.spawned[0]!;

    expect(service.input({ terminalId, data: "ls -la\r" })).toEqual({ ok: true });
    expect(service.resize({ terminalId, cols: 132, rows: 50 })).toEqual({ ok: true });

    expect(pty.writes).toEqual(["ls -la\r"]);
    expect(pty.resizes).toEqual([{ cols: 132, rows: 50 }]);
  });

  it("rejects out-of-bounds or non-integer dimensions with ValidationError", async () => {
    const { service, spawner } = createHarness();

    const invalid = [
      { cols: 1, rows: 24 },
      { cols: 501, rows: 24 },
      { cols: 80.5, rows: 24 },
      { cols: Number.NaN, rows: 24 },
      { cols: 80, rows: 0 },
      { cols: 80, rows: 201 },
      { cols: 80, rows: 12.2 },
    ];

    for (const dims of invalid) {
      await expect(service.open({ projectId: "proj-1", ...dims })).rejects.toThrow(ValidationError);
    }
    expect(spawner.spawned).toHaveLength(0);

    const { terminalId } = await service.open({ projectId: "proj-1", cols: 2, rows: 1 });
    for (const dims of invalid) {
      expect(() => service.resize({ terminalId, ...dims })).toThrow(ValidationError);
    }
    expect(() => service.resize({ terminalId, cols: 500, rows: 200 })).not.toThrow();
  });

  it("throws NotFoundError on input and resize for unknown or closed terminals", async () => {
    const { service } = createHarness();

    expect(() => service.input({ terminalId: "missing", data: "hi" })).toThrow(NotFoundError);
    expect(() => service.resize({ terminalId: "missing", cols: 80, rows: 24 })).toThrow(
      NotFoundError,
    );

    const { terminalId } = await service.open({ projectId: "proj-1", cols: 80, rows: 24 });
    service.close({ terminalId });

    expect(() => service.input({ terminalId, data: "hi" })).toThrow(NotFoundError);
    expect(() => service.resize({ terminalId, cols: 80, rows: 24 })).toThrow(NotFoundError);
  });

  it("closes a terminal cleanly and treats repeated or unknown close as idempotent", async () => {
    const { service, spawner, liveOutput } = createHarness();
    const { terminalId } = await service.open({ projectId: "proj-1", cols: 80, rows: 24 });
    const pty = spawner.spawned[0]!;
    const key = terminalKey(terminalId);

    const sink = createRecordingSink();
    liveOutput.subscribe(key, sink);

    expect(service.close({ terminalId })).toEqual({ ok: true });
    expect(pty.killed).toBe(1);
    expect(pty.dataDisposed).toBe(1);
    expect(pty.exitDisposed).toBe(1);
    expect(liveOutput.isOpen(key)).toBe(false);
    expect(sink.ended).toEqual(["removed"]);

    // Double-close and unknown-id close are idempotent no-ops.
    expect(service.close({ terminalId })).toEqual({ ok: true });
    expect(service.close({ terminalId: "never-existed" })).toEqual({ ok: true });
    expect(pty.killed).toBe(1);
  });

  it("catches already-exited errors from kill during close and still closes LiveOutputHub", async () => {
    const { service, spawner, liveOutput } = createHarness();
    const { terminalId } = await service.open({ projectId: "proj-1", cols: 80, rows: 24 });
    const pty = spawner.spawned[0]!;
    pty.killError = new Error("ESRCH: already exited");

    expect(service.close({ terminalId })).toEqual({ ok: true });
    expect(liveOutput.isOpen(terminalKey(terminalId))).toBe(false);
  });

  it("cleans up the session and closes the LiveOutputHub channel when the process self-exits", async () => {
    const { service, spawner, liveOutput, entries } = createHarness({ maxTerminals: 1 });
    const { terminalId } = await service.open({ projectId: "proj-1", cols: 80, rows: 24 });
    const pty = spawner.spawned[0]!;
    const key = terminalKey(terminalId);

    const sink = createRecordingSink();
    liveOutput.subscribe(key, sink);

    pty.emitExit(0);

    expect(liveOutput.isOpen(key)).toBe(false);
    expect(sink.ended).toEqual(["removed"]);
    expect(pty.dataDisposed).toBe(1);
    expect(pty.exitDisposed).toBe(1);
    expect(() => service.input({ terminalId, data: "after-exit" })).toThrow(NotFoundError);
    expect(entries).toContainEqual(
      expect.objectContaining({
        level: "debug",
        message: "terminal exited",
        fields: expect.objectContaining({ terminalId, exitCode: 0 }),
      }),
    );

    // Exiting frees the slot against maxTerminals.
    await expect(service.open({ projectId: "proj-1", cols: 80, rows: 24 })).resolves.toEqual({
      terminalId: "term-2",
    });
  });

  it("enforces maxTerminals with ConflictError and frees capacity on close", async () => {
    const { service } = createHarness({ maxTerminals: 2 });

    const first = await service.open({ projectId: "proj-1", cols: 80, rows: 24 });
    await service.open({ projectId: "proj-1", cols: 80, rows: 24 });

    await expect(service.open({ projectId: "proj-1", cols: 80, rows: 24 })).rejects.toThrow(
      ConflictError,
    );

    service.close({ terminalId: first.terminalId });

    await expect(service.open({ projectId: "proj-1", cols: 80, rows: 24 })).resolves.toEqual({
      terminalId: "term-3",
    });
  });

  it("kills and closes every open terminal on shutdown even if one kill throws", async () => {
    const { service, spawner, liveOutput } = createHarness();
    const first = await service.open({ projectId: "proj-1", cols: 80, rows: 24 });
    const second = await service.open({ projectId: "proj-2", cols: 80, rows: 24 });
    const firstPty = spawner.spawned[0]!;
    const secondPty = spawner.spawned[1]!;
    firstPty.killError = new Error("already dead");

    const firstSink = createRecordingSink();
    const secondSink = createRecordingSink();
    liveOutput.subscribe(terminalKey(first.terminalId), firstSink);
    liveOutput.subscribe(terminalKey(second.terminalId), secondSink);

    service.shutdown();

    expect(firstPty.killed).toBe(1);
    expect(secondPty.killed).toBe(1);
    expect(liveOutput.isOpen(terminalKey(first.terminalId))).toBe(false);
    expect(liveOutput.isOpen(terminalKey(second.terminalId))).toBe(false);
    expect(firstSink.ended).toEqual(["removed"]);
    expect(secondSink.ended).toEqual(["removed"]);
    expect(() => service.input({ terminalId: second.terminalId, data: "x" })).toThrow(
      NotFoundError,
    );
  });

  it("exposes a factory returning TerminalServicePort", async () => {
    const spawner = new FakePtySpawner();
    const liveOutput = new LiveOutputHub();
    const { logger } = recordingLogger();
    const service = createTerminalService({
      spawner,
      liveOutput,
      resolveCwd: () => "/tmp",
      newId: () => "factory-1",
      logger,
    });

    const opened = await service.open({ projectId: "p", cols: 80, rows: 24 });
    expect(opened).toEqual({ terminalId: "factory-1" });
    service.shutdown();
  });
});
