import type { ModelRef } from "../provider/models.js";
import type { UsageSnapshot } from "../provider/profiles.js";
import { MAX_PARKS } from "./parking.js";
import { roomOf, withoutCutoff } from "./routing.js";
import { nextTeamActions } from "./scheduler.js";
import { routingFor } from "./scheduling/quotaStop.js";
import type { ReviewSeat, SchedulerInput, TeamAction } from "./scheduling/teamActions.js";
import type { Random } from "./seededRandom.fixtures.js";
import { usageUntil } from "./team.fixtures.js";
import type { TeamTask } from "./teamModel.js";

const FIVE_HOURS = 300;

/** Accounts that run out of quota during a simulated run, and get it back at a time that is known. */
export class SimulatedQuota {
  /** How full the five-hour window of an account is, and the minute it starts again. */
  private readonly windows = new Map<string, { used: number; resetsAt: number }>();
  /** With the minute an account opens again, or null when nobody knows. */
  private readonly spent = new Map<string, number | null>();

  constructor(
    private readonly random: Random,
    private readonly minute: () => number,
    private readonly at: (minute: number, run: () => void) => void,
  ) {}

  /** Its owner or an earlier run has used some of the account already. */
  begin(profileId: string): void {
    const resetsAt = this.minute() + this.random.int(1, FIVE_HOURS);
    this.windows.set(profileId, { used: this.random.int(0, 95), resetsAt });
    this.at(resetsAt, () => this.windows.delete(profileId));
  }

  /** What one turn costs. */
  use(profileId: string): void {
    const window = this.windows.get(profileId);
    if (window !== undefined) window.used = Math.min(99, window.used + this.random.int(0, 4));
  }

  spendForGood(profileId: string): void {
    this.spent.set(profileId, null);
  }

  /** Now and then the time of the reset moves. */
  spend(profileId: string): void {
    if (this.spent.has(profileId)) return;
    const opensAt = this.minute() + this.random.int(20, 400);
    this.spent.set(profileId, opensAt);
    this.at(opensAt, () => {
      this.spent.delete(profileId);
      if (this.random.chance(0.3)) this.spend(profileId);
    });
  }

  /** Whether a session of the account is cut off now, by a limit whose end is known. */
  cutsOff(profileId: string): boolean {
    if (!this.random.chance(0.05)) return false;
    this.spend(profileId);
    return this.spent.get(profileId) !== null;
  }

  readings(): Record<string, UsageSnapshot> {
    const profileIds = new Set([...this.spent.keys(), ...this.windows.keys()]);
    return Object.fromEntries(
      [...profileIds].map((id) => {
        const window = this.windows.get(id);
        const spentUntil = this.spent.get(id);
        const hours = spentUntil == null ? null : spentUntil / 60;
        return [
          id,
          usageUntil(
            id,
            ...(this.spent.has(id) ? [{ used: 100, hours }] : []),
            ...(window === undefined
              ? []
              : [{ used: window.used, hours: window.resetsAt / 60, minutes: FIVE_HOURS }]),
          ),
        ];
      }),
    );
  }

  /** The rule that a decision breaks, or null. */
  brokenRule(input: SchedulerInput, action: TeamAction): string | null {
    const subject = input.tasks.find((task) => "taskId" in action && task.id === action.taskId);
    const closed = openedBy(input, action).find((ref) => {
      // A fix of a run with a number of its own is held back by the provider only.
      const isFree = action.type === "send_back" && input.routing.usageReserve !== "auto";
      const routing = isFree ? withoutCutoff(input.routing) : routingFor(subject!, input.routing);
      const room = roomOf(ref, routing, input.routing.activeSessions[ref.profileId]);
      return room?.state === "closed" && room.opensAt !== null;
    });
    if (closed) return `${action.type} starts on ${closed.profileId}, which has no quota`;
    if (action.type !== "mark_task" || action.code !== "no_quota") return null;
    const task = input.tasks.find(({ id }) => id === action.taskId)!;
    if ((task.parkCount ?? 0) >= MAX_PARKS) return null;
    const isAnyUnknown = [...this.spent.values()].includes(null);
    if (isAnyUnknown && !couldWait(input, task)) return null;
    return `${task.id} is given up although a reset is known`;
  }
}

function couldWait(input: SchedulerInput, task: TeamTask): boolean {
  const tasks = input.tasks.map((entry) => ({ ...entry, parked: undefined }));
  return nextTeamActions({ ...input, tasks }).some(
    (action) => action.type === "park_task" && action.taskId === task.id,
  );
}

function openedBy(input: SchedulerInput, action: TeamAction): ModelRef[] {
  const refsOf = (seats: ReviewSeat[]) => seats.map(({ ref }) => ref);
  switch (action.type) {
    case "start_worker":
    case "start_pipeline_stage":
      return [action.assignee];
    case "start_judge":
      return [action.judge];
    case "start_reviews":
    case "seat_reviewers":
      return refsOf(action.reviewers);
    case "send_back":
      return input.tasks.flatMap(({ id, assignee }) =>
        id === action.taskId && assignee !== null ? [assignee] : [],
      );
    default:
      return [];
  }
}
