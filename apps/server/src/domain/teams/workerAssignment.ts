import {
  agentsWithMode,
  pickAssignee,
  profileHeadroom,
  startingMode,
  withSessionReserved,
  workerPreferences,
  type ModelRef,
  type PermissionMode,
  type ProviderEntry,
  type RoutingContext,
  type RoutingTable,
  type TeamAction,
  type TeamRun,
  type TeamTask,
} from "@chorus/core";

/** Which accounts actually take a scheduled worker, or a set of attempts, at dispatch time. */
type StartWorkerAction = Extract<TeamAction, { type: "start_worker" }>;

/**
 * What a run says about agents of the owner's list that it leaves out, or null. A CLI that lacks
 * the project's permission mode refuses to start, and one without a read-only mode cannot review.
 */
export function leftOutNotice(
  { reviewers, judges, byKind, ...byDifficulty }: RoutingTable,
  workerMode: PermissionMode,
  entries: readonly ProviderEntry[],
): string | null {
  const labels = (lists: ModelRef[][], mode: PermissionMode) => {
    const named = new Set(lists.flat().map((ref) => ref.profileId));
    return entries
      .filter(({ profile }) => profile.enabled && named.has(profile.id))
      .filter(({ capabilities }) => !capabilities.permissionModes.includes(mode))
      .map(({ profile }) => profile.label);
  };
  const forKinds = Object.values(byKind ?? {}).flatMap((lists) => Object.values(lists ?? {}));
  const notices = [
    ...labels([...Object.values(byDifficulty), ...forKinds], workerMode).map(
      (label) =>
        `${label} gets no tasks in this run, because it has no "${workerMode}" permission mode, which this project uses.`,
    ),
    ...labels([reviewers, judges], "plan").map(
      (label) => `${label} does not review or judge, because it has no read-only mode.`,
    ),
  ];
  return notices.length === 0 ? null : notices.join(" ");
}

export function resolveSoloAssignee(
  run: TeamRun,
  task: TeamTask,
  scheduled: ModelRef,
  ctx: RoutingContext,
):
  { kind: "ready"; assignee: ModelRef } | { kind: "defer" } | { kind: "escalate"; reason: string } {
  const prefs = agentsWithMode(
    workerPreferences(run.options.routing, task.planned, task.assignee),
    ctx.workerMode,
    ctx,
  );
  if (
    task.assignee !== null &&
    prefs.includes(task.assignee) &&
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
  const prefs = agentsWithMode(
    workerPreferences(run.options.routing, task.planned, task.assignee),
    startingMode(task.planned, ctx.workerMode),
    ctx,
  );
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
