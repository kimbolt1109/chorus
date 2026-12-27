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
  private isMakingRoom = false;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly memory: MemoryProbe | undefined,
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
    const cap = this.capNow(this.freeMemory, maxParallel, countAgents(active));
    this.isShort = cap < maxParallel;
    this.announce(run.id, cap, maxParallel);
    return cap;
  }

  /**
   * Has `rest` put quiet sessions to rest when memory is what keeps the next agent from starting,
   * until the run has room for all its agents. Says whether any was. `rest` asks its argument
   * between two sessions, which reads free memory again and counts what came free.
   */
  async makeRoom(
    run: TeamRun,
    active: () => SchedulerInput["active"],
    rest: (hasRoom: () => boolean) => Promise<string[]>,
  ): Promise<boolean> {
    const { memory, freeMemory } = this;
    if (memory === undefined || freeMemory === null || this.isMakingRoom) return false;
    const { maxParallel } = run.options;
    const openAgents = countAgents(active());
    const cap = this.capNow(freeMemory, maxParallel, openAgents);
    if (cap === maxParallel || openAgents < cap) return false;

    this.isMakingRoom = true;
    let before = memory.freeBytes();
    try {
      const rested = await rest(() => {
        const now = memory.freeBytes();
        freeMemory.credit(now - before);
        before = now;
        return this.capNow(freeMemory, maxParallel, countAgents(active())) === maxParallel;
      });
      return rested.length > 0;
    } finally {
      this.isMakingRoom = false;
    }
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

  private capNow(freeMemory: FreeMemoryTracker, maxParallel: number, openAgents: number): number {
    const freeBytes = freeMemory.freeBytes(openAgents);
    return memoryParallelCap({ maxParallel, openAgents, freeBytes });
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

function countAgents({ workers, reviewers, judges }: SchedulerInput["active"]): number {
  return [workers, reviewers, judges]
    .flatMap((counts) => Object.values(counts))
    .reduce((sum, count) => sum + count, 0);
}
