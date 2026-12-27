import type { SchedulerInput, TeamRun } from "@chorus/core";

import {
  FreeMemoryTracker,
  MEMORY_REREAD_MS,
  memoryParallelCap,
  type MemoryProbe,
} from "./memoryCap.js";

/** How many agents a run may have open for now, and the notes that tell its owner when that changes. */
export class RunMemoryCap {
  /** The last cap posted for this run, so each change is announced once. */
  private lastPosted: number | null = null;
  private readonly freeMemory: FreeMemoryTracker | null;
  /** Whether the last answer was below the run's own limit. */
  private isShort = false;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    memory: MemoryProbe | undefined,
    private readonly post: (runId: string, text: string) => void,
  ) {
    this.freeMemory = memory === undefined ? null : new FreeMemoryTracker(memory);
  }

  /**
   * The run's own limit, reduced while free memory is short. It counts the agents already open and
   * is never below one; each change is posted to the run once.
   */
  slotLimit(run: TeamRun, active: SchedulerInput["active"]): number {
    const { maxParallel } = run.options;
    if (this.freeMemory === null) return maxParallel;
    const openAgents = [active.workers, active.reviewers, active.judges]
      .flatMap((counts) => Object.values(counts))
      .reduce((sum, count) => sum + count, 0);
    const cap = memoryParallelCap({
      maxParallel,
      openAgents,
      freeBytes: this.freeMemory.freeBytes(openAgents),
    });
    this.isShort = cap < maxParallel;
    this.announce(run.id, cap, maxParallel);
    return cap;
  }

  /**
   * Has `look` called in a while when work waits and memory is why, because memory that comes free
   * tells nobody. Replaces an earlier call, so there is never more than one timer.
   */
  lookAgainLater(isWorkWaiting: boolean, look: () => void): void {
    this.stopLooking();
    if (!isWorkWaiting || !this.isShort) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.freeMemory?.forget();
      look();
    }, MEMORY_REREAD_MS);
    this.timer.unref();
  }

  stopLooking(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  private announce(runId: string, cap: number, maxParallel: number): void {
    if (cap < maxParallel && cap !== this.lastPosted) {
      this.lastPosted = cap;
      this.post(
        runId,
        `Memory is short: running ${cap} agent${cap === 1 ? "" : "s"} at a time instead of ${maxParallel}.`,
      );
    } else if (cap === maxParallel && this.lastPosted !== null && this.lastPosted < maxParallel) {
      this.lastPosted = maxParallel;
      this.post(runId, `Memory is back: running ${maxParallel} agents at a time.`);
    }
  }
}
