import { spendTableEvenly } from "./accountOrder.js";
import type { TeamRun, TeamTask, TeamTaskStatus } from "./teamModel.js";
import { createSessionBudget } from "./scheduling/sessionBudget.js";
import {
  admitSendBack,
  decideReviewedTask,
  pickMergeAction,
  startReviewRound,
} from "./scheduling/reviewSteps.js";
import { seatWaitingReviewers } from "./scheduling/reviewPanel.js";
import type { SchedulerInput, TeamAction } from "./scheduling/teamActions.js";
import { resolvePendingTask, startJudge, startReadyTasks } from "./scheduling/workSteps.js";

export type { ReviewSeat, SchedulerInput, TeamAction } from "./scheduling/teamActions.js";

/** While any task is in one of these, the run is not done and has no completion action. */
const UNFINISHED_STATUSES: readonly TeamTaskStatus[] = [
  "pending",
  "ready",
  "running",
  "awaiting_judge",
  "judging",
  "awaiting_review",
  "in_review",
  "reviewed",
  "passed",
  "merging",
];

/** Tasks in the order of the plan; tasks the plan does not list keep their relative order, last. */
function inPlanOrder(run: TeamRun, tasks: TeamTask[]): TeamTask[] {
  const planned = run.plan?.tasks ?? [];
  const rankOf = (task: TeamTask, position: number): number => {
    const index = planned.findIndex((entry) => entry.id === task.planned.id);
    return index === -1 ? planned.length + position : index;
  };
  return tasks
    .map((task, position) => ({ task, rank: rankOf(task, position) }))
    .sort((first, second) => first.rank - second.rank)
    .map((entry) => entry.task);
}

function completionActions(tasks: TeamTask[], active: SchedulerInput["active"]): TeamAction[] {
  // The last merge may be in while its check still runs, in the folder the final check needs.
  if (tasks.length === 0 || active.merging) return [];
  if (tasks.some((task) => UNFINISHED_STATUSES.includes(task.status))) return [];
  if (tasks.some((task) => task.status === "escalated")) return [];
  if (tasks.some((task) => task.status === "merged")) return [{ type: "start_integration" }];
  return [{ type: "fail_run", reason: "no task completed" }];
}

/** The run with the accounts of its preferences in the order in which they are best used now. */
function spendingEvenly({ run, routing }: SchedulerInput): TeamRun {
  const { options } = run;
  return {
    ...run,
    options: { ...options, routing: spendTableEvenly(options.routing, routing) },
  };
}

/**
 * The whole team decision in one pure function: given the run, its tasks and what is open right
 * now, say what to do next. Work that finishes (review decisions, merges, reviews) is handled
 * before work that starts, so slots go to completing tasks first.
 */
export function nextTeamActions(input: SchedulerInput): TeamAction[] {
  if (input.run.status !== "running") return [];
  const run = spendingEvenly(input);

  const tasks = inPlanOrder(run, input.tasks);
  const withStatus = (status: TeamTaskStatus): TeamTask[] =>
    tasks.filter((task) => task.status === status);
  const tasksByPlannedId = new Map(tasks.map((task) => [task.planned.id, task]));
  const budget = createSessionBudget(input, tasks);
  const actions: TeamAction[] = [];
  const add = (action: TeamAction | null): void => {
    if (action) actions.push(action);
  };

  for (const task of withStatus("reviewed")) {
    add(admitSendBack(task, decideReviewedTask(task, run.options), budget, run.options));
  }
  add(pickMergeAction(tasks, input.active));
  for (const task of withStatus("in_review")) add(seatWaitingReviewers(task, run, budget));
  for (const task of withStatus("awaiting_review")) add(startReviewRound(task, run, budget));
  for (const task of withStatus("awaiting_judge")) add(startJudge(task, run, budget));
  for (const task of withStatus("pending")) add(resolvePendingTask(task, tasksByPlannedId));
  actions.push(...startReadyTasks(withStatus("ready"), run, budget));
  actions.push(...completionActions(tasks, input.active));
  return actions;
}
