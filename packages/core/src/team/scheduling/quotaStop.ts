import type { ModelRef } from "../../provider/models.js";
import { isParked, MAX_PARKS, wakeTime } from "../parking.js";
import { withoutCutoff, withoutReserve, type RoutingContext } from "../routing.js";
import type { TeamTask } from "../teamModel.js";
import { reopening, type Reopening } from "./depletion.js";
import { areFilesFree, isUnderWay, type SessionBudget } from "./sessionBudget.js";
import type { TeamAction } from "./teamActions.js";

/**
 * `go`: somebody can serve, now or once an account is free. `asleep`: the task waits for quota
 * already. Otherwise it has to be put to wait, or to be handed to its owner.
 */
export type QuotaStop = "go" | "asleep" | TeamAction;

/**
 * Whether somebody has worked on the task, so that it is to be finished rather than begun. Its
 * attempts do not tell: they count from 0 again after each stage and when another worker takes over.
 */
function hasBegun(task: TeamTask): boolean {
  if (task.attempts > 0 || (task.status !== "pending" && task.status !== "ready")) return true;
  return isUnderWay(task) || task.priorAttempt?.branch !== undefined;
}

/**
 * The accounts as this task may use them. The reserve is kept from new tasks only, and the owner can
 * let a task pass the run's cutoff as well.
 */
export function routingFor(task: TeamTask, ctx: RoutingContext): RoutingContext {
  const begun = hasBegun(task) ? withoutReserve(ctx) : ctx;
  const allowed = task.isPastCutoff === true ? withoutCutoff(ctx) : begun;
  const { parked } = task;
  if (parked === undefined || !isParked(task, ctx.now)) return allowed;
  // Right after a restart no quota has been read, and that does not mean that there is some.
  const until = Date.parse(parked.opensAt);
  const unread = ctx.profiles
    .filter(
      ({ profile, capabilities }) => capabilities.reportsQuota && ctx.quota[profile.id] == null,
    )
    .map(({ profile }) => ({ profileId: profile.id, until }));
  return { ...allowed, limits: [...(ctx.limits ?? []), ...unread] };
}

/** What becomes of a task whose next step needs one of `prefs`; `reason` is told to the owner. */
export function quotaStop(
  task: TeamTask,
  prefs: readonly ModelRef[],
  ctx: RoutingContext,
  reason: string,
): QuotaStop {
  return stopUntil(task, reopening(prefs, ctx), ctx.now, reason);
}

/** Whether the task has waited as often in a row as it may. */
export function isWorn(task: TeamTask): boolean {
  return (task.parkCount ?? 0) >= MAX_PARKS;
}

/** A reset that is known is waited for, up to three times in a row. */
export function stopUntil(
  task: TeamTask,
  opening: Reopening,
  now: number,
  reason: string,
): QuotaStop {
  if (opening.kind === "open") return "go";
  if (isParked(task, now)) return "asleep";
  if (opening.kind === "opens" && !isWorn(task)) {
    const { profileId, at, canStartAnyway } = opening;
    const until = wakeTime(at, now);
    return { type: "park_task", taskId: task.id, profileId, opensAt: at, until, canStartAnyway };
  }
  return {
    type: "mark_task",
    taskId: task.id,
    status: "escalated",
    reason: isWorn(task) ? `${reason}, and it waited for a reset ${MAX_PARKS} times` : reason,
    code: "no_quota",
  };
}

/** A task that waited for quota gave up its files, and goes on once nobody else works in them. */
export function hasItsFiles(task: TeamTask, budget: SessionBudget): boolean {
  if (task.parked === undefined) return true;
  if (!areFilesFree(task, budget)) return false;
  budget.heldAreas.push(task.planned.area);
  return true;
}
