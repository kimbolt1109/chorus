import { isParked, isParkedLong, type Parked, type TeamAction, type TeamTask } from "@chorus/core";

import type { ProviderRegistryPort } from "@/domain/providers/providerPorts.js";
import { clockTime } from "@/lib/clockTime.js";

import type { TeamPersistence } from "./teamPersistence.js";

type ParkTaskAction = Extract<TeamAction, { type: "park_task" }>;

/** The clock may be set, or the computer sleep, so a long wait looks at the time now and then. */
const LONGEST_SLEEP_MS = 5 * 60_000;

export interface QuotaWaitsDeps {
  runId: string;
  persistence: TeamPersistence;
  providers: Pick<ProviderRegistryPort, "getEntry" | "refreshQuota">;
  /** A wait is over, so the scheduler is to look at the run again. */
  onWake: () => void;
}

/**
 * The tasks of one run that wait until an account has quota. What they wait for is stored on them,
 * so a restart changes nothing.
 */
export class QuotaWaits {
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** What the owner was told: the account and the time it opens. */
  private readonly told = new Set<string>();

  constructor(private readonly deps: QuotaWaitsDeps) {}

  park({ taskId, profileId, opensAt, until, canStartAnyway }: ParkTaskAction): void {
    const { persistence, runId } = this.deps;
    const parked: Parked = {
      until: new Date(until).toISOString(),
      opensAt: new Date(opensAt).toISOString(),
      profileId,
      canStartAnyway,
    };
    const task = persistence.updateTask(runId, taskId, (current) => ({
      ...current,
      parked,
      parkCount: (current.parkCount ?? 0) + 1,
    }));
    if (task !== null) this.tell(task, parked);
  }

  /** Has the scheduler called at the end of the next wait. Replaces an earlier call. */
  wakeLater(): void {
    this.stop();
    const now = this.deps.persistence.now();
    const times = this.waiting(now).map(({ parked }) => Date.parse(parked!.until));
    if (times.length === 0) return;
    const wait = Math.min(Math.min(...times) - now, LONGEST_SLEEP_MS);
    this.timer = setTimeout(() => void this.wake(now), wait);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  /** Reads the quota of the accounts that should be open by now, so that the scheduler sees it. */
  private async wake(since: number): Promise<void> {
    this.timer = null;
    const now = this.deps.persistence.now();
    const woken = this.tasks().filter((task) => isParked(task, since) && !isParked(task, now));
    if (woken.length === 0) {
      this.wakeLater();
      return;
    }
    const accounts = new Set(woken.map(({ parked }) => parked!.profileId));
    await Promise.all(
      [...accounts].map((id) => this.deps.providers.refreshQuota(id).catch(() => undefined)),
    );
    this.deps.onWake();
  }

  private waiting(now: number): TeamTask[] {
    return this.tasks().filter((task) => isParked(task, now));
  }

  private tasks(): TeamTask[] {
    return this.deps.persistence.listTasks(this.deps.runId);
  }

  private tell(task: TeamTask, parked: Parked): void {
    const { persistence, providers, runId } = this.deps;
    const key = `${parked.profileId} ${parked.opensAt}`;
    if (this.told.has(key)) return;
    this.told.add(key);
    const account = providers.getEntry(parked.profileId)?.profile.label ?? parked.profileId;
    const choices = [
      ...(parked.canStartAnyway ? ["use the account anyway"] : []),
      ...(canChangeHands(task) ? ["give the task to another account"] : []),
      "skip it",
    ];
    const at = clockTime(parked.opensAt, new Date(persistence.now()));
    persistence.postSystem(
      runId,
      `Task "${task.planned.id}" waits for ${account}, which opens at ${at}, and then goes on by itself. You can also ${choices.join(", ")} or stop the run.`,
      isParkedLong(task, persistence.now()) ? "user" : "all",
    );
  }
}

/** Whether another account may take over a task that waits. Only a plain task's fix can be. */
export function canChangeHands(task: Pick<TeamTask, "status" | "planned">): boolean {
  if (task.status === "ready") return true;
  return task.status === "reviewed" && task.planned.topology === "solo";
}
