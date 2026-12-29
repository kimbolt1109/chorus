import {
  crampedTasks,
  nextTeamActions,
  type SchedulerInput,
  type TeamAction,
  type TeamRun,
  type TeamTask,
} from "@chorus/core";

import {
  FreeMemoryTracker,
  MEMORY_REREAD_MS,
  memoryParallelCap,
  type MemoryProbe,
} from "./memoryCap.js";

/** Whether a task is at a point where its next step needs a free session. */
export function waitsForSlot(task: TeamTask): boolean {
  if (task.status === "in_review") {
    return task.reviewPanel?.seats.some(({ seated }) => !seated) === true;
  }
  return ["ready", "awaiting_judge", "awaiting_review", "reviewed"].includes(task.status);
}

/** How many agents a run may have open for now, and the notes that tell its owner when that changes. */
export class RunMemoryCap {
  /** The last cap posted for this run, so each change is announced once. */
  private lastPosted: number | null = null;
  private readonly freeMemory: FreeMemoryTracker | null;
  /** Whether the last answer was below the run's own limit. */
  private isShort = false;
  private isMakingRoom = false;
  /** Whether the last `nextActions` left out a start that is to wait for `makeRoom`. */
  isHoldingBack = false;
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
   * The scheduler's next actions within what memory allows. Attempts that would run one by one, or
   * fewer of them, only because memory is short are left out until `makeRoom` has had its turn,
   * which `hasLookedForRoom` says.
   */
  nextActions(unlimited: SchedulerInput, hasLookedForRoom: boolean): TeamAction[] {
    const slotLimit = this.slotLimit(unlimited.run, unlimited.active);
    const input = { ...unlimited, slotLimit };
    const actions = nextTeamActions(input);
    const cramped = hasLookedForRoom ? new Set<string>() : crampedTasks(input, actions);
    this.isHoldingBack = cramped.size > 0;
    return actions.filter((action) => !("taskId" in action) || !cramped.has(action.taskId));
  }

  /**
   * Has `rest` put quiet sessions to rest when memory is what keeps `wanted` more agents from
   * starting, until the run has room for all its agents. `rest` asks its argument between two
   * sessions, which reads free memory again and counts what came free. Says whether the scheduler
   * should look again: a session was put to rest, or a start was held back for this.
   */
  async makeRoom(
    run: TeamRun,
    active: () => SchedulerInput["active"],
    wanted: () => number,
    rest: (hasRoom: () => boolean) => Promise<string[]>,
  ): Promise<boolean> {
    const { memory, freeMemory } = this;
    if (memory === undefined || freeMemory === null || this.isMakingRoom) return false;
    const { maxParallel } = run.options;
    const openAgents = countAgents(active());
    const cap = this.capNow(freeMemory, maxParallel, openAgents);
    if (cap === maxParallel || openAgents + wanted() <= cap) return this.isHoldingBack;

    this.isMakingRoom = true;
    let before = memory.freeBytes();
    try {
      const rested = await rest(() => {
        const now = memory.freeBytes();
        freeMemory.credit(now - before);
        before = now;
        return this.capNow(freeMemory, maxParallel, countAgents(active())) === maxParallel;
      });
      return rested.length > 0 || this.isHoldingBack;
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

/** The agents a run has open; one that waits long for its provider is not counted. */
export function countAgents({ workers, reviewers, judges }: SchedulerInput["active"]): number {
  return [workers, reviewers, judges]
    .flatMap((counts) => Object.values(counts))
    .reduce((sum, count) => sum + count, 0);
}
