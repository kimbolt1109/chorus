import {
  pickAssignee,
  profileHeadroom,
  withSessionReserved,
  workerPreferences,
  type ModelRef,
  type RoutingContext,
  type TeamAction,
  type TeamRun,
  type TeamTask,
} from "@chorus/core";

/** Which accounts actually take a scheduled worker, or a set of attempts, at dispatch time. */
type StartWorkerAction = Extract<TeamAction, { type: "start_worker" }>;

export function resolveSoloAssignee(
  run: TeamRun,
  task: TeamTask,
  scheduled: ModelRef,
  ctx: RoutingContext,
):
  { kind: "ready"; assignee: ModelRef } | { kind: "defer" } | { kind: "escalate"; reason: string } {
  const prefs = workerPreferences(run.options.routing, task.planned, task.assignee);
  if (
    task.assignee !== null &&
    profileHeadroom(task.assignee.profileId, ctx, task.assignee.model) === "available"
  ) {
    return { kind: "ready", assignee: task.assignee };
  }
  if (profileHeadroom(scheduled.profileId, ctx, scheduled.model) === "available") {
    return { kind: "ready", assignee: scheduled };
  }
  const alternate = pickAssignee(prefs, ctx);
  if (alternate !== null) return { kind: "ready", assignee: alternate };

  if (prefs.some((ref) => profileHeadroom(ref.profileId, ctx, ref.model) === "busy")) {
    return { kind: "defer" };
  }
  return {
    kind: "escalate",
    reason: `No provider with available quota for ${task.planned.difficulty} tasks`,
  };
}

export function resolveVariantActions(
  run: TeamRun,
  task: TeamTask,
  actions: readonly StartWorkerAction[],
  initialCtx: RoutingContext,
):
  | { kind: "ready"; actions: StartWorkerAction[] }
  | { kind: "defer" }
  | { kind: "escalate"; reason: string } {
  let ctx = initialCtx;
  const prefs = workerPreferences(run.options.routing, task.planned, task.assignee);
  const usedProfiles: string[] = [];
  const resolved: StartWorkerAction[] = [];

  for (const action of actions) {
    const chosen =
      profileHeadroom(action.assignee.profileId, ctx, action.assignee.model) === "available"
        ? action.assignee
        : pickAssignee(prefs, ctx, usedProfiles);
    if (chosen === null) {
      if (prefs.some((ref) => profileHeadroom(ref.profileId, ctx, ref.model) === "busy")) {
        return { kind: "defer" };
      }
      return {
        kind: "escalate",
        reason: `No provider with available headroom for ${task.planned.difficulty} variant task`,
      };
    }
    resolved.push({ ...action, assignee: chosen });
    usedProfiles.push(chosen.profileId);
    ctx = withSessionReserved(ctx, chosen.profileId);
  }

  return { kind: "ready", actions: resolved };
}
