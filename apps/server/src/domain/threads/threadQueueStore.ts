import type { Run, Thread, TurnInput } from "@chorus/core";

import type { Store } from "@/domain/persistence/store.js";
import type { UnitOfWork } from "@/domain/streams/unitOfWork.js";

import type { ThreadSendOptions } from "./threadPorts.js";
import { emitThreadEvent, emitThreadUpsert, listAllRunsAscending } from "./threadRecovery.js";
import { ownerMark } from "./userMessages.js";

/** Persists run queue, starting/running transitions, checkpoints, and queued-run cancellations. */
export class ThreadQueueStore {
  constructor(
    private readonly store: Store,
    private readonly unitOfWork: UnitOfWork,
    private readonly clock: () => string,
    private readonly newId: () => string,
  ) {}

  enqueueRun(
    thread: Thread,
    input: TurnInput,
    onInserted: (runId: string) => number,
    from?: ThreadSendOptions,
  ): Run {
    const now = this.clock();
    const runId = this.newId();
    return this.unitOfWork.run((tx) => {
      const latestThread = tx.getThread(thread.id) ?? thread;
      const run: Run = {
        id: runId,
        threadId: thread.id,
        ordinal: tx.lastRunOrdinal(thread.id) + 1,
        status: "queued",
        input,
        ...ownerMark(from),
        model: latestThread.model,
        mode: latestThread.mode,
        checkpointRef: null,
        failure: null,
        tokens: null,
        queuedAt: now,
        startedAt: null,
        endedAt: null,
      };
      const queuedCount = onInserted(runId);
      const updatedThread: Thread = { ...latestThread, queuedCount, updatedAt: now };
      tx.putRun(run);
      tx.putThread(updatedThread);
      emitThreadEvent(tx, thread.id, { type: "run.upserted", run });
      emitThreadUpsert(tx, updatedThread);
      return run;
    });
  }

  createInterruptedRun(thread: Thread, input: TurnInput): Run {
    const now = this.clock();
    const runId = this.newId();
    return this.unitOfWork.run((tx) => {
      const run: Run = {
        id: runId,
        threadId: thread.id,
        ordinal: tx.lastRunOrdinal(thread.id) + 1,
        status: "interrupted",
        input,
        model: thread.model,
        mode: thread.mode,
        checkpointRef: null,
        failure: null,
        tokens: null,
        queuedAt: now,
        startedAt: null,
        endedAt: now,
      };
      tx.putRun(run);
      emitThreadEvent(tx, thread.id, { type: "run.upserted", run });
      return run;
    });
  }

  /** A run for a turn the CLI started by itself; no message of ours began it. */
  createBackgroundRun(thread: Thread): string {
    const now = this.clock();
    const runId = this.newId();
    this.unitOfWork.run((tx) => {
      const latestThread = tx.getThread(thread.id) ?? thread;
      const run: Run = {
        id: runId,
        threadId: thread.id,
        ordinal: tx.lastRunOrdinal(thread.id) + 1,
        status: "running",
        input: { text: "", attachments: [] },
        model: latestThread.model,
        mode: latestThread.mode,
        checkpointRef: null,
        failure: null,
        tokens: null,
        queuedAt: now,
        startedAt: now,
        endedAt: null,
      };
      const updated: Thread = {
        ...latestThread,
        status: "running",
        lastRunId: runId,
        lastError: null,
        updatedAt: now,
      };
      tx.putRun(run);
      tx.putThread(updated);
      emitThreadEvent(tx, thread.id, { type: "run.upserted", run });
      emitThreadUpsert(tx, updated);
    });
    return runId;
  }

  markStarting(threadId: string, runId: string, remainingQueue: number): void {
    const now = this.clock();
    this.unitOfWork.run((tx) => {
      const thread = tx.getThread(threadId);
      const run = tx.getRun(runId);
      if (thread === null || run === null) return;
      // The mode it starts in, which may not be the one it was queued under.
      const startingRun: Run = { ...run, status: "running", startedAt: now, mode: thread.mode };
      const startingThread: Thread = {
        ...thread,
        status: "starting",
        lastRunId: startingRun.id,
        lastError: null,
        queuedCount: remainingQueue,
        updatedAt: now,
      };
      tx.putRun(startingRun);
      tx.putThread(startingThread);
      emitThreadEvent(tx, threadId, { type: "run.upserted", run: startingRun });
      emitThreadUpsert(tx, startingThread);
    });
  }

  /** Saves the words a run is sent with, when they changed while it waited. */
  recordInput(threadId: string, runId: string, input: TurnInput): void {
    this.unitOfWork.run((tx) => {
      const run = tx.getRun(runId);
      if (run === null || run.input.text === input.text) return;
      const updated: Run = { ...run, input };
      tx.putRun(updated);
      emitThreadEvent(tx, threadId, { type: "run.upserted", run: updated });
    });
  }

  recordCheckpoint(threadId: string, runId: string, refName: string): void {
    this.unitOfWork.run((tx) => {
      const run = tx.getRun(runId);
      if (run === null) return;
      const updated: Run = { ...run, checkpointRef: refName };
      tx.putRun(updated);
      emitThreadEvent(tx, threadId, { type: "run.upserted", run: updated });
    });
  }

  persistNativeSessionId(threadId: string, nativeSessionId: string | null): void {
    this.unitOfWork.run((tx) => {
      const thread = tx.getThread(threadId);
      if (thread === null || thread.nativeSessionId === nativeSessionId) return;
      const updated: Thread = { ...thread, nativeSessionId, updatedAt: this.clock() };
      tx.putThread(updated);
      emitThreadUpsert(tx, updated);
    });
  }

  markRunningIfStarting(threadId: string): void {
    this.unitOfWork.run((tx) => {
      const thread = tx.getThread(threadId);
      if (thread === null || thread.status !== "starting") return;
      const updated: Thread = { ...thread, status: "running", updatedAt: this.clock() };
      tx.putThread(updated);
      emitThreadUpsert(tx, updated);
    });
  }

  cancelRuns(threadId: string, runIds: readonly string[], remainingQueue: number): void {
    const now = this.clock();
    this.unitOfWork.run((tx) => {
      for (const runId of runIds) {
        const run = tx.getRun(runId);
        if (run !== null && run.status === "queued") {
          const stopped: Run = { ...run, status: "interrupted", endedAt: now };
          tx.putRun(stopped);
          emitThreadEvent(tx, threadId, { type: "run.upserted", run: stopped });
        }
      }
      const thread = tx.getThread(threadId);
      if (thread !== null) {
        const updated: Thread = { ...thread, queuedCount: remainingQueue, updatedAt: now };
        tx.putThread(updated);
        emitThreadUpsert(tx, updated);
      }
    });
  }

  cancelOrphanedQueuedRuns(threadId: string): void {
    const queued = listAllRunsAscending(this.store, threadId)
      .filter((run) => run.status === "queued")
      .map((run) => run.id);
    if (queued.length === 0) return;
    this.cancelRuns(threadId, queued, 0);
  }
}
