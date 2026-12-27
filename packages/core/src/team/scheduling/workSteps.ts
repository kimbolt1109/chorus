import type { ModelRef } from "../../provider/models.js";
import {
  agentsWithMode,
  pickAssignee,
  providerIdentityOf,
  startingMode,
  supportsPlan,
  workerPreferences,
} from "../routing.js";
import type { TeamRun, TeamTask } from "../teamModel.js";
import { areasOverlap } from "./areas.js";
import { allPrefsDepleted } from "./depletion.js";
import { reserveSessions, type SessionBudget } from "./sessionBudget.js";
import {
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
  const judge = pickAssignee(prefs, budget.routing, authorJudges);
  if (!judge) {
    return allPrefsDepleted(prefs, budget.routing)
      ? { type: "mark_task", taskId: task.id, status: "escalated", reason: "no judge with quota" }
      : null;
  }
  if (budget.freeSlots < 1) return null;
  reserveSessions(budget, [judge]);
  return { type: "start_judge", taskId: task.id, judge };
}

function withoutMode(difficulty: string, mode: string | undefined): string {
  return `no agent for ${difficulty} tasks has the permission mode "${mode}"`;
}

/** Why a ready task can never start as planned, or null when waiting may help. */
function escalationReason(
  task: TeamTask,
  prefs: ModelRef[],
  ceiling: number,
  budget: SessionBudget,
): string | null {
  const { planned } = task;
  if (allPrefsDepleted(prefs, budget.routing)) {
    return `no provider with quota for ${planned.difficulty} tasks`;
  }
  const minimum = minimumWorkers(planned);
  if (ceiling < minimum) {
    return `${planned.topology} needs at least ${minimum} workers but at most ${ceiling} can run at once for ${planned.difficulty} tasks`;
  }
  return null;
}

/**
 * Starts ready tasks in plan order while slots remain. A task whose area overlaps work in flight
 * is skipped. A task that needs more slots than are free stops the pass so it is not starved, but
 * later tasks are still checked for escalation, which needs no slot. A multi-worker task that the
 * preferences can never fully staff starts with as many workers as they can field, at least two.
 */
export function startReadyTasks(
  readyTasks: TeamTask[],
  run: TeamRun,
  budget: SessionBudget,
): TeamAction[] {
  const actions: TeamAction[] = [];
  let stopped = budget.reviewWaitingForSlots;
  for (const task of readyTasks) {
    const { planned } = task;
    if (budget.heldAreas.some((held) => areasOverlap(planned.area, held))) continue;

    if (planned.topology === "pipeline") {
      const stages = planned.stages ?? [];
      const stageIndex = task.pipeline?.completedStages.length ?? 0;
      if (stages.length === 0) {
        actions.push({
          type: "mark_task",
          taskId: task.id,
          status: "escalated",
          reason: "pipeline task has no stages",
        });
        continue;
      }
      if (stageIndex >= stages.length) {
        actions.push({ type: "mark_task", taskId: task.id, status: "awaiting_review" });
        continue;
      }
      const stage = stages[stageIndex]!;
      const stagePrefs = agentsWithMode(
        workerPreferences(run.options.routing, stage, task.assignee),
        budget.routing.workerMode,
        budget.routing,
      );
      if (stagePrefs.length === 0) {
        actions.push({
          type: "mark_task",
          taskId: task.id,
          status: "escalated",
          reason: withoutMode(stage.difficulty, budget.routing.workerMode),
        });
        continue;
      }
      if (allPrefsDepleted(stagePrefs, budget.routing)) {
        actions.push({
          type: "mark_task",
          taskId: task.id,
          status: "escalated",
          reason: `no provider with quota for ${stage.difficulty} pipeline stage ${stage.id}`,
        });
        continue;
      }
      if (stopped || budget.freeSlots < 1) {
        stopped = true;
        continue;
      }
      const prevProfile = task.pipeline?.completedStages.at(-1)?.assignee.profileId;
      const assignee = pickAssignee(
        stagePrefs,
        budget.routing,
        prevProfile === undefined ? [] : [prevProfile],
      );
      if (assignee === null) continue;
      reserveSessions(budget, [assignee]);
      budget.heldAreas.push(planned.area);
      actions.push({
        type: "start_pipeline_stage",
        taskId: task.id,
        stageIndex,
        stageId: stage.id,
        assignee,
      });
      continue;
    }

    const mode = startingMode(planned, budget.routing.workerMode);
    const prefs = agentsWithMode(
      workerPreferences(run.options.routing, planned, task.assignee),
      mode,
      budget.routing,
    );
    const ceiling = staffingCeiling(prefs, budget.routing, run.options.maxParallel);
    const reason =
      prefs.length === 0
        ? withoutMode(planned.difficulty, mode)
        : escalationReason(task, prefs, ceiling, budget);
    if (reason !== null) {
      actions.push({ type: "mark_task", taskId: task.id, status: "escalated", reason });
      continue;
    }
    if (stopped) continue;

    const size = Math.min(workerCount(planned), ceiling);
    if (size > budget.freeSlots) {
      stopped = true;
      continue;
    }
    const assignees = pickWorkers(prefs, size, budget.routing);
    if (assignees.length < size) continue;

    reserveSessions(budget, assignees);
    budget.heldAreas.push(planned.area);
    assignees.forEach((assignee, index) => {
      actions.push({
        type: "start_worker",
        taskId: task.id,
        assignee,
        variant: variantFor(planned, index, size),
      });
    });
  }
  return actions;
}
