import type { ModelRef } from "../provider/models.js";
import type { UsageSnapshot } from "../provider/profiles.js";
import { MAX_PARKS } from "./parking.js";
import { roomOf, withoutCutoff, withoutReserve } from "./routing.js";
import { nextTeamActions } from "./scheduler.js";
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
  private isUnread = false;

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
      if (this.random.chance(0.4)) this.spend(profileId);
    });
  }

  /** Whether a session of the account is cut off now, by a limit whose end is known. */
  cutsOff(profileId: string): boolean {
    if (!this.random.chance(0.12)) return false;
    this.spend(profileId);
    return this.spent.get(profileId) !== null;
  }

  /** Uriel has just started and asks each account in a minute. */
  forgetReadings(): void {
    this.isUnread = true;
    this.at(this.minute() + 1, () => {
      this.isUnread = false;
    });
  }

  readings(): Record<string, UsageSnapshot> {
    return this.isUnread ? {} : this.actual();
  }

  private actual(): Record<string, UsageSnapshot> {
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

  /**
   * The rule that a decision breaks, or null. `hasBegun` is what the simulation has seen, whatever
   * the scheduler makes of the task.
   */
  brokenRule(input: SchedulerInput, action: TeamAction, hasBegun: boolean): string | null {
    const subject = input.tasks.find((task) => "taskId" in action && task.id === action.taskId);
    // A task that waits does not take an account that nobody has asked yet for an open one.
    const isWaiting = Date.parse(subject?.parked?.opensAt ?? "") > input.routing.now;
    const known = isWaiting ? { ...input.routing, quota: this.actual() } : input.routing;
    const ownRouting = hasBegun ? withoutReserve(known) : known;
    const closed = openedBy(input, action).find((ref) => {
      // A fix of a run with a number of its own is held back by the provider only.
      const isFree = action.type === "send_back" && input.routing.usageReserve !== "auto";
      const routing = isFree ? withoutCutoff(known) : ownRouting;
      const room = roomOf(ref, routing, input.routing.activeSessions[ref.profileId]);
      return room?.state === "closed" && room.opensAt !== null;
    });
    if (closed) return `${action.type} starts on ${closed.profileId}, which has no quota`;
    if (action.type === "park_task" && hasBegun) {
      const { profileId, taskId } = action;
      const isHeld = roomOf({ profileId }, ownRouting)?.state === "closed";
      return isHeld ? null : `${taskId} waits for the reserve although its work has begun`;
    }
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
