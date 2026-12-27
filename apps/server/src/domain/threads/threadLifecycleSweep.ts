import { ThreadSchema, type Preferences, type Thread } from "@chorus/core";

import type { Store } from "@/domain/persistence/store.js";
import type { UnitOfWork } from "@/domain/streams/unitOfWork.js";
import type { Logger } from "@/lib/logger.js";

import { IDLE_SESSION_CLOSE_MS } from "./idleSession.js";
import {
  awakeThread,
  isSnoozeDue,
  needsWake,
  readLifecyclePreferences,
  shouldAutoSettle,
} from "./threadLifecycle.js";
import { emitThreadUpsert } from "./threadRecovery.js";

export const LIFECYCLE_SWEEP_MS = 60_000;

export interface ThreadLifecycleSweepDeps {
  store: Store;
  unitOfWork: UnitOfWork;
  preferences: () => Preferences;
  isSessionBusy: (threadId: string) => boolean;
  closeSession: (threadId: string) => Promise<void>;
  /** Closes the sessions of settled and archived threads whose work has ended since. */
  closePutAwaySessions: (nowMs: number) => Promise<void>;
  /** Puts sessions quiet for at least `idleMs` to rest; returns the ids it rested. */
  restIdleSessions: (nowMs: number, idleMs: number) => Promise<string[]>;
  /** Rests quiet sessions before their time while the PC is short of memory. */
  restForMemory: () => Promise<unknown>;
  /** Wired in the composition root to close the thread's open terminals on settle. */
  onThreadSettled?: (threadId: string) => void;
  clock: () => string;
  logger: Logger;
}

/** Wakes snoozed threads, settles stale ones, and drops the runtime a settled thread no longer needs. */
export class ThreadLifecycleSweep {
  private timer: NodeJS.Timeout | null = null;
  private sweeping = false;

  constructor(private readonly deps: ThreadLifecycleSweepDeps) {}

  /** A message wakes a snoozed thread, or reopens a settled one, before its turn starts. */
  wake(threadId: string): void {
    const thread = this.deps.store.getThread(threadId);
    if (thread === null || !needsWake(thread)) return;
    const now = this.deps.clock();
    this.deps.unitOfWork.run((tx) => {
      const current = tx.getThread(threadId);
      if (current === null || !needsWake(current)) return;
      const woken = awakeThread(current, now);
      tx.putThread(woken);
      emitThreadUpsert(tx, woken);
    });
  }

  /** Closes the terminals and the idle provider session a settled thread no longer needs. */
  async closeIdleRuntime(threadId: string): Promise<void> {
    this.deps.onThreadSettled?.(threadId);
    if (!this.deps.isSessionBusy(threadId)) await this.deps.closeSession(threadId);
  }

  /** Wakes every due snooze, then settles the idle threads older than `autoSettleDays`. */
  async sweep(): Promise<void> {
    if (this.sweeping) return;
    this.sweeping = true;
    try {
      const now = this.deps.clock();
      const nowMs = Date.parse(now);
      if (!Number.isFinite(nowMs)) return;
      const preferences = readLifecyclePreferences(this.deps.preferences());
      for (const thread of this.deps.store.listThreads({ includeArchived: false })) {
        if (isSnoozeDue(thread, nowMs)) {
          this.wake(thread.id);
        } else if (shouldAutoSettle(thread, preferences, nowMs)) {
          await this.settle(thread.id, preferences, nowMs);
        }
      }
      await this.deps.closePutAwaySessions(nowMs);
      const idleMs = IDLE_SESSION_CLOSE_MS[this.deps.preferences().performanceProfile];
      await this.deps.restIdleSessions(nowMs, idleMs);
      await this.deps.restForMemory();
    } finally {
      this.sweeping = false;
    }
  }

  /** Periodic sweep; `unref` keeps the timer from holding the process open. */
  startTimers(intervalMs = LIFECYCLE_SWEEP_MS): void {
    if (this.timer !== null) return;
    const timer = setInterval(() => {
      void this.sweep().catch((error: unknown) => {
        this.deps.logger.warn("lifecycle sweep failed", { error });
      });
    }, intervalMs);
    timer.unref();
    this.timer = timer;
  }

  stopTimers(): void {
    const timer = this.timer;
    this.timer = null;
    if (timer !== null) clearInterval(timer);
  }

  private async settle(
    threadId: string,
    preferences: ReturnType<typeof readLifecyclePreferences>,
    nowMs: number,
  ): Promise<void> {
    const now = this.deps.clock();
    const settled = this.deps.unitOfWork.run((tx) => {
      const current = tx.getThread(threadId);
      if (current === null || current.lifecycle === "settled") return null;
      if (!shouldAutoSettle(current, preferences, nowMs) || this.deps.isSessionBusy(current.id)) {
        return null;
      }
      const next: Thread = ThreadSchema.parse({
        ...current,
        lifecycle: "settled",
        snoozedUntil: null,
        updatedAt: now,
      });
      tx.putThread(next);
      emitThreadUpsert(tx, next);
      return next;
    });
    if (settled !== null) await this.closeIdleRuntime(settled.id);
  }
}
