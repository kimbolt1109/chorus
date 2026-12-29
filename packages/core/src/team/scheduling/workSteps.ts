import type { ModelRef } from "../../provider/models.js";
import {
  agentsWithMode,
  pickAssignee,
  providerIdentityOf,
  type RoutingContext,
  startingMode,
  supportsPlan,
  workerPreferences,
} from "../routing.js";
import type { RoutingTable, TeamRun, TeamTask } from "../teamModel.js";
import type { PlannedTask } from "../teamPlan.js";
import { areasOverlap } from "./areas.js";
import { allPrefsDepleted, whenStaffed } from "./depletion.js";
import { hasItsFiles, quotaStop, routingFor, stopUntil, type QuotaStop } from "./quotaStop.js";
import { isIdle, isUnderWay, reserveSessions, type SessionBudget } from "./sessionBudget.js";
import {
  ceilingWithQuota,
  minimumWorkers,
  pickWorkers,
  staffingCeiling,
  variantFor,
  workerCount,
} from "./staffing.js";
import type { TeamAction } from "./teamActions.js";

/**
 * Moves a pending task forward once its dependencies settle, skips it when one broke, and hands
 * it to the user when the plan names a dependency that does not exist.
 */
export function resolvePendingTask(
  task: TeamTask,
  tasksByPlannedId: ReadonlyMap<string, TeamTask>,
): TeamAction | null {
  const dependencies = task.planned.dependsOn.map((id) => ({
    id,
    status: tasksByPlannedId.get(id)?.status,
  }));
  const broken = dependencies.find(
    (dependency) => dependency.status === "failed" || dependency.status === "cancelled",
  );
  if (broken) {
    return {
      type: "mark_task",
      taskId: task.id,
      status: "skipped",
      reason: `dependency ${broken.id} ${broken.status}`,
    };
  }
  const missing = dependencies.find((dependency) => dependency.status === undefined);
  if (missing) {
    return {
      type: "mark_task",
      taskId: task.id,
      status: "escalated",
      reason: `dependency ${missing.id} missing`,
    };
  }
  const settled = dependencies.every(
    (dependency) => dependency.status === "merged" || dependency.status === "skipped",
  );
  return settled ? { type: "mark_task", taskId: task.id, status: "ready" } : null;
}

/** Starts a judge for a task whose variants are all finished. */
export function startJudge(task: TeamTask, run: TeamRun, budget: SessionBudget): TeamAction | null {
  const prefs = run.options.routing.judges.filter((ref) =>
    supportsPlan(ref.profileId, budget.routing),
  );
  if (prefs.length === 0) {
    return {
      type: "mark_task",
      taskId: task.id,
      status: "escalated",
      reason: "no read-only judge",
    };
  }
  // A model tends to prefer its own provider's work, so an outsider judges when one can.
  const authors = new Set(
    (task.candidateProfileIds ?? []).map((id) => providerIdentityOf(id, budget.routing)),
  );
  const authorJudges = prefs
    .map((ref) => ref.profileId)
    .filter((id) => authors.has(providerIdentityOf(id, budget.routing)));
  const routing = routingFor(task, budget.routing);
  const stop = quotaStop(task, prefs, routing, "no judge with quota");
  if (stop === "asleep") return null;
  if (stop !== "go") return stop;
  const judge = pickAssignee(prefs, routing, authorJudges);
  if (!judge || !hasItsFiles(task, budget) || budget.freeSlots < 1) return null;
  reserveSessions(budget, [judge]);
  return { type: "start_judge", taskId: task.id, judge };
}

function withoutMode(difficulty: string, mode: string | undefined): string {
  return `no agent for ${difficulty} tasks has the permission mode "${mode}"`;
}

/** Whether a ready task can be staffed as planned, and what becomes of it when it cannot. */
function staffingStop(
  task: TeamTask,
  prefs: ModelRef[],
  ceiling: number,
  maxParallel: number,
  ctx: RoutingContext,
): QuotaStop {
  const { planned } = task;
  const minimum = minimumWorkers(planned);
  const isDepleted = allPrefsDepleted(prefs, ctx);
  if (!isDepleted && ceiling >= minimum) return "go";
  const tooFew = (most: number) =>
    `${planned.topology} needs at least ${minimum} workers but at most ${most} can run at once for ${planned.difficulty} tasks`;
  const most = ceilingWithQuota(prefs, ctx, maxParallel);
  if (most > 0 && most < minimum) {
    return { type: "mark_task", taskId: task.id, status: "escalated", reason: tooFew(most) };
  }
  const reason = isDepleted
    ? `no provider with quota for ${planned.difficulty} tasks`
    : tooFew(ceiling);
  return stopUntil(task, whenStaffed(prefs, ctx, minimum), ctx.now, reason);
}

/**
 * How many of a task's `wanted` workers to start now, 0 to wait. While something is open, waiting
 * frees slots. With nothing open it does not: the task starts with the slots there are, and when
 * even its smallest group does not fit, that group runs one after another.
 */
function workersForNow(planned: PlannedTask, wanted: number, budget: SessionBudget): number {
  if (wanted <= budget.freeSlots) return wanted;
  if (!isIdle(budget) || budget.freeSlots < 1) return 0;
  return Math.max(minimumWorkers(planned), budget.freeSlots);
}

/**
 * The next stage of a pipeline task, "wait" when no slot is free, or null when its accounts are
 * busy. A task that has finished a stage keeps its files while it waits.
 */
function nextStageAction(
  task: TeamTask,
  run: TeamRun,
  budget: SessionBudget,
  isHeld: boolean,
): TeamAction | "wait" | null {
  const { planned } = task;
  const stages = planned.stages ?? [];
  const stageIndex = task.pipeline?.completedStages.length ?? 0;
  const escalate = (reason: string): TeamAction => ({
    type: "mark_task",
    taskId: task.id,
    status: "escalated",
    reason,
  });
  if (stages.length === 0) return escalate("pipeline task has no stages");
  const stage = stages[stageIndex];
  if (stage === undefined) {
    budget.heldAreas.push(planned.area);
    return { type: "mark_task", taskId: task.id, status: "awaiting_review" };
  }
  const mode = budget.routing.workerMode;
  const prefs = agentsWithMode(
    workerPreferences(run.options.routing, stage, task.assignee),
    mode,
    budget.routing,
  );
  if (prefs.length === 0) return escalate(withoutMode(stage.difficulty, mode));
  const routing = routingFor(task, budget.routing);
  const reason = `no provider with quota for ${stage.difficulty} pipeline stage ${stage.id}`;
  const stop = quotaStop(task, prefs, routing, reason);
  if (stop === "asleep") return null;
  if (stop !== "go") return stop;
  if (isUnderWay(task)) budget.heldAreas.push(planned.area);
  if (isHeld || budget.freeSlots < 1) return "wait";
  const previous = task.pipeline?.completedStages.at(-1)?.assignee.profileId;
  const assignee = pickAssignee(prefs, routing, previous === undefined ? [] : [previous]);
  if (assignee === null) return null;
  reserveSessions(budget, [assignee]);
  if (!isUnderWay(task)) budget.heldAreas.push(planned.area);
  return { type: "start_pipeline_stage", taskId: task.id, stageIndex, stageId: stage.id, assignee };
}

/**
 * How a ready task is done, and by whom. A session that a usage limit cut off goes on alone, and so
 * does whoever carries out what a debate decided; only a plain task's branch can change hands.
 */
function wayOfWork(task: TeamTask, table: RoutingTable): { planned: PlannedTask; by: ModelRef[] } {
  const { planned, assignee, cutOffThreadId, approach } = task;
  const by = workerPreferences(table, planned, assignee);
  if (cutOffThreadId === undefined && approach === undefined) return { planned, by };
  const isOwnOnly = cutOffThreadId !== undefined && planned.topology !== "solo" && assignee;
  return { planned: { ...planned, topology: "solo" }, by: isOwnOnly ? [assignee] : by };
}

/**
 * Starts ready tasks in plan order while slots remain, those between two stages first. A task whose
 * area overlaps work in flight is skipped. A task that needs more slots than are free stops the
 * pass so it is not starved, but later tasks are still checked for escalation, which needs no slot.
 * A multi-worker task that the preferences can never fully staff starts with as many workers as
 * they can field, at least two.
 */
export function startReadyTasks(
  readyTasks: TeamTask[],
  run: TeamRun,
  budget: SessionBudget,
): TeamAction[] {
  const actions: TeamAction[] = [];
  let stopped = budget.reviewWaitingForSlots;
  // Between two stages a task holds its files, unless it has waited for quota meanwhile.
  const rankOf = (task: TeamTask) => (!isUnderWay(task) ? 2 : task.parked === undefined ? 0 : 1);
  const inTurn = readyTasks.toSorted((a, b) => rankOf(a) - rankOf(b));
  for (const task of inTurn) {
    if (budget.heldAreas.some((held) => areasOverlap(task.planned.area, held))) continue;

    if (task.planned.topology === "pipeline") {
      const action = nextStageAction(task, run, budget, stopped);
      if (action === "wait") stopped = true;
      else if (action !== null) actions.push(action);
      continue;
    }

    const { planned, by } = wayOfWork(task, run.options.routing);
    const mode = startingMode(planned, budget.routing.workerMode);
    const prefs = agentsWithMode(by, mode, budget.routing);
    const { maxParallel } = run.options;
    const routing = routingFor(task, budget.routing);
    const ceiling = staffingCeiling(prefs, routing, maxParallel);
    if (prefs.length === 0) {
      const reason = withoutMode(planned.difficulty, mode);
      actions.push({ type: "mark_task", taskId: task.id, status: "escalated", reason });
      continue;
    }
    const stop = staffingStop({ ...task, planned }, prefs, ceiling, maxParallel, routing);
    if (stop !== "go" && stop !== "asleep") actions.push(stop);
    if (stop !== "go" || stopped) continue;

    const size = workersForNow(planned, Math.min(workerCount(planned), ceiling), budget);
    if (size === 0) {
      stopped = true;
      continue;
    }
    const assignees = pickWorkers(prefs, size, routing);
    if (assignees.length < size) continue;

    const oneAtATime = size > budget.freeSlots;
    reserveSessions(budget, oneAtATime ? assignees.slice(0, 1) : assignees);
    budget.heldAreas.push(planned.area);
    assignees.forEach((assignee, index) => {
      actions.push({
        type: "start_worker",
        taskId: task.id,
        assignee,
        variant: variantFor(planned, index, size),
        ...(oneAtATime ? { oneAtATime } : {}),
      });
    });
  }
  return actions;
}
