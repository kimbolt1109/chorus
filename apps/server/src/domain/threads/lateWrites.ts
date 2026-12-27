import type { ThreadItem } from "@chorus/core";

import type { StoreWriter } from "@/domain/persistence/store.js";
import { StoreRefusedError } from "@/domain/persistence/storeRefused.js";
import type { StoreWrites } from "@/domain/streams/unitOfWork.js";
import { runGuarded } from "@/lib/guarded.js";
import type { Logger } from "@/lib/logger.js";

import { notSavedNotice, savedAgainNotice } from "./sessionNotices.js";
import { emitThreadEvent } from "./threadRecovery.js";

const FIRST_RETRY_MS = 1_000;
const LONGEST_RETRY_MS = 15_000;
/** How long the database may refuse a chat's writes before its owner is told. */
export const TELL_AFTER_MS = 60_000;

export interface LateWritesDeps {
  unitOfWork: StoreWrites;
  logger: Logger;
  /** The run a word about the chat belongs in, or null when it has none. */
  currentRunId: (threadId: string) => string | null;
  /** Shows a chat afresh to whoever has it open, with `unsavedNotice` in it. */
  refresh: (threadId: string) => void;
}

interface Backlog {
  writes: Array<() => void>;
  sinceMs: number;
  refusal: StoreRefusedError;
  /** Where the owner was told that nothing can be saved. */
  toldIn: string | null;
}

/**
 * The writes of chats at work. A provider goes on whether or not the database takes what it says, so
 * a write that is refused for now, as on a full disk, is kept and made again until it is taken. The
 * writes of one chat keep their order. Any other error is thrown to whoever made the write.
 */
export class LateWrites {
  private readonly backlogs = new Map<string, Backlog>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private waitMs = FIRST_RETRY_MS;
  private stopped = false;

  constructor(private readonly deps: LateWritesDeps) {}

  of(threadId: string): StoreWrites {
    return {
      run: (write: (tx: StoreWriter) => void) => {
        this.make(threadId, () => this.deps.unitOfWork.run(write));
      },
    };
  }

  /** Makes a write now, or else later. It has to be a single transaction, since it can run twice. */
  make(threadId: string, write: () => void): void {
    const backlog = this.backlogs.get(threadId);
    if (backlog !== undefined) {
      backlog.writes.push(write);
      return;
    }
    // Each try on a locked database holds up the whole server, so only the retry makes one.
    const locked = [...this.backlogs.values()].find(({ refusal }) => refusal.reason === "locked");
    if (locked !== undefined) {
      this.keep(threadId, write, locked.refusal);
      return;
    }
    try {
      write();
    } catch (error) {
      if (!(error instanceof StoreRefusedError)) throw error;
      this.keep(threadId, write, error);
    }
  }

  /** Makes a chat's kept writes before a newer one is made. Throws when they are refused again. */
  catchUp(threadId: string): void {
    const backlog = this.backlogs.get(threadId);
    if (backlog !== undefined && !this.replay(threadId, backlog)) throw backlog.refusal;
  }

  /** What the owner is told while a chat cannot be saved. */
  unsavedNotice(threadId: string): ThreadItem | null {
    const backlog = this.backlogs.get(threadId);
    if (backlog === undefined || backlog.toldIn === null) return null;
    const { toldIn: runId, refusal } = backlog;
    return { runId, item: notSavedNotice(runId, refusal.because.now) };
  }

  /** The chat is gone, and what was still to be saved of it. */
  forget(threadId: string): void {
    this.backlogs.delete(threadId);
  }

  /** Makes the kept writes one last time; those refused again are lost. */
  stop(): void {
    this.stopped = true;
    if (this.timer !== null) clearTimeout(this.timer);
    this.replayAll();
    for (const [threadId, { writes, refusal }] of this.backlogs) {
      const count = writes.length;
      this.deps.logger.error("the end of a chat was lost", { threadId, count, error: refusal });
    }
    this.backlogs.clear();
  }

  private keep(threadId: string, write: () => void, refusal: StoreRefusedError): void {
    this.deps.logger.error("a chat cannot be saved now, and is kept in memory", {
      threadId,
      error: refusal,
    });
    this.backlogs.set(threadId, { writes: [write], sinceMs: Date.now(), refusal, toldIn: null });
    this.schedule();
  }

  private schedule(): void {
    if (this.timer !== null || this.stopped || this.backlogs.size === 0) return;
    this.timer = setTimeout(
      () => {
        this.timer = null;
        this.replayAll();
        this.tellOwners();
        this.waitMs = this.backlogs.size === 0 ? FIRST_RETRY_MS : nextWait(this.waitMs);
        this.schedule();
      },
      Math.min(this.waitMs, this.msUntilTelling()),
    );
    this.timer.unref();
  }

  /** How soon the next owner has to be told, which must not wait for the end of a long pause. */
  private msUntilTelling(): number {
    const dueMs = [...this.backlogs.values()]
      .filter(({ toldIn }) => toldIn === null)
      .map(({ sinceMs }) => sinceMs + TELL_AFTER_MS - Date.now());
    return Math.max(FIRST_RETRY_MS, Math.min(...dueMs, LONGEST_RETRY_MS));
  }

  private replayAll(): void {
    for (const [threadId, backlog] of [...this.backlogs]) {
      if (!this.replay(threadId, backlog) && backlog.refusal.reason === "locked") return;
    }
  }

  /** Whether every kept write of the chat is made now. */
  private replay(threadId: string, backlog: Backlog): boolean {
    const { writes, sinceMs } = backlog;
    for (let write = writes[0]; write !== undefined; write = writes[0]) {
      try {
        write();
      } catch (error) {
        if (error instanceof StoreRefusedError) {
          backlog.refusal = error;
          return false;
        }
        this.deps.logger.error("a kept write of a chat failed", { threadId, error });
      }
      writes.shift();
    }
    if (this.backlogs.get(threadId) !== backlog) return true;
    this.backlogs.delete(threadId);
    const lateMs = Date.now() - sinceMs;
    this.deps.logger.info("a chat could be saved again", { threadId, lateMs });
    if (backlog.toldIn !== null) this.tellSaved(threadId, backlog.toldIn, backlog.refusal, lateMs);
    return true;
  }

  private tellOwners(): void {
    for (const [threadId, backlog] of this.backlogs) {
      if (backlog.toldIn !== null || Date.now() - backlog.sinceMs < TELL_AFTER_MS) continue;
      runGuarded(this.deps.logger, "could not say that a chat is not saved", { threadId }, () => {
        backlog.toldIn = this.deps.currentRunId(threadId);
        if (backlog.toldIn !== null) this.deps.refresh(threadId);
      });
    }
  }

  private tellSaved(
    threadId: string,
    runId: string,
    { because }: StoreRefusedError,
    lateMs: number,
  ): void {
    const item = savedAgainNotice(runId, because.then, lateMs);
    this.of(threadId).run((tx) => {
      if (tx.getThread(threadId) === null || tx.getRun(runId) === null) return;
      tx.putItem(threadId, runId, item);
      emitThreadEvent(tx, threadId, { type: "item.upserted", runId, item });
    });
  }
}

function nextWait(waitMs: number): number {
  return Math.min(waitMs * 2, LONGEST_RETRY_MS);
}
