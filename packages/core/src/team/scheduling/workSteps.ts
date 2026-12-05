import type { ModelRef } from "../../provider/models.js";
import {
  allPrefsDepleted,
  pickAssignee,
  type RoutingContext,
  withSessionReserved,
} from "../routing.js";
import type { TeamRun, TeamTask } from "../teamModel.js";
import type { PlannedTask } from "../teamPlan.js";
import { areasOverlap } from "./areas.js";
import { reserveSessions, type SessionBudget } from "./sessionBudget.js";
import type { TeamAction } from "./teamActions.js";

/** Moves a pending task forward once its dependencies settle, or skips it when one broke. */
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
  const settled = dependencies.every(
    (dependency) => dependency.status === "merged" || dependency.status === "skipped",
  );
  return settled ? { type: "mark_task", taskId: task.id, status: "ready" } : null;
}

/** Starts a judge for a task whose variants are all finished. */
export function startJudge(task: TeamTask, run: TeamRun, budget: SessionBudget): TeamAction | null {
  const prefs = run.options.routing.judges;
  const judge = pickAssignee(prefs, budget.routing);
  if (!judge) {
    return allPrefsDepleted(prefs, budget.routing)
      ? { type: "mark_task", taskId: task.id, status: "escalated", reason: "no judge with quota" }
      : null;
  }
  if (budget.freeSlots < 1) return null;
  reserveSessions(budget, [judge]);
  return { type: "start_judge", taskId: task.id, judge };
}

function workerCount(planned: PlannedTask): number {
  switch (planned.topology) {
    case "solo":
      return 1;
    case "best_of_n":
      return planned.n ?? 2;
    case "debate":
      return 2;
  }
}

/** Picks up to `count` workers, putting each on a profile the earlier ones are not on when it can. */
function pickWorkers(prefs: ModelRef[], count: number, ctx: RoutingContext): ModelRef[] {
  const picked: ModelRef[] = [];
  let current = ctx;
  while (picked.length < count) {
    const ref = pickAssignee(
      prefs,
      current,
      picked.map((worker) => worker.profileId),
    );
    if (!ref) break;
    picked.push(ref);
    current = withSessionReserved(current, ref.profileId);
  }
  return picked;
}

function variantFor(planned: PlannedTask, index: number, of: number) {
  switch (planned.topology) {
    case "solo":
      return null;
    case "best_of_n":
      return { index, of, mode: "attempt" as const };
    case "debate":
      return { index, of, mode: "proposal" as const };
  }
}

/**
 * Starts ready tasks in plan order while slots remain. A task whose area overlaps work in flight
 * is skipped; a task that needs more slots than are free stops the pass so it is not starved.
 */
export function startReadyTasks(
  readyTasks: TeamTask[],
  run: TeamRun,
  budget: SessionBudget,
): TeamAction[] {
  const actions: TeamAction[] = [];
  for (const task of readyTasks) {
    if (budget.freeSlots < 1) break;
    const { planned } = task;
    if (budget.heldAreas.some((held) => areasOverlap(planned.area, held))) continue;

    const prefs = run.options.routing[planned.difficulty];
    const wanted = workerCount(planned);
    const assignees = pickWorkers(prefs, wanted, budget.routing);
    if (assignees.length === 0) {
      if (allPrefsDepleted(prefs, budget.routing)) {
        actions.push({
          type: "mark_task",
          taskId: task.id,
          status: "escalated",
          reason: `no provider with quota for ${planned.difficulty} tasks`,
        });
      }
      continue;
    }
    if (wanted > budget.freeSlots) break;
    if (assignees.length < wanted) continue;

    reserveSessions(budget, assignees);
    budget.heldAreas.push(planned.area);
    assignees.forEach((assignee, index) => {
      actions.push({
        type: "start_worker",
        taskId: task.id,
        assignee,
        variant: variantFor(planned, index, wanted),
      });
    });
  }
  return actions;
}
