import type { ModelRef } from "../provider/models.js";
import type { UsageSnapshot } from "../provider/profiles.js";
import { MAX_PARKS } from "./parking.js";
import { roomOf } from "./routing.js";
import { nextTeamActions } from "./scheduler.js";
import type { ReviewSeat, SchedulerInput, TeamAction } from "./scheduling/teamActions.js";
import type { Random } from "./seededRandom.fixtures.js";
import { usageUntil } from "./team.fixtures.js";
import type { TeamTask } from "./teamModel.js";

/** Accounts that run out of quota during a simulated run, and get it back at a time that is known. */
export class SimulatedQuota {
  /** With the minute an account opens again, or null when nobody knows. */
  private readonly spent = new Map<string, number | null>();

  constructor(
    private readonly random: Random,
    private readonly minute: () => number,
    private readonly at: (minute: number, run: () => void) => void,
  ) {}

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
    return Object.fromEntries(
      [...this.spent].map(([id, opensAt]) => [
        id,
        usageUntil(id, { used: 100, hours: opensAt === null ? null : opensAt / 60 }),
      ]),
    );
  }

  /** The rule that a decision breaks, or null. */
  brokenRule(input: SchedulerInput, action: TeamAction): string | null {
    const closed = openedBy(input, action).find((ref) => {
      const room = roomOf(ref, input.routing);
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
