import type { TeamRun, TeamRunStatus, TeamTask, TeamTaskStatus } from "@chorus/core";

/** The four board columns, in the order a task moves through them. */
export type ColumnId = "waiting" | "working" | "review" | "done";

export interface Column {
  id: ColumnId;
  title: string;
  tasks: TeamTask[];
}

const COLUMN_OF: Record<TeamTaskStatus, ColumnId> = {
  pending: "waiting",
  ready: "waiting",
  // A task that needs a person is still waiting on that person, not running.
  escalated: "waiting",
  failed: "waiting",
  running: "working",
  merging: "working",
  awaiting_judge: "review",
  judging: "review",
  awaiting_review: "review",
  in_review: "review",
  reviewed: "review",
  passed: "review",
  merged: "done",
  skipped: "done",
  cancelled: "done",
};

const COLUMN_TITLES: Record<ColumnId, string> = {
  waiting: "Waiting",
  working: "Working",
  review: "In review",
  done: "Merged",
};

export function columnId(status: TeamTaskStatus): ColumnId {
  return COLUMN_OF[status];
}

/**
 * Groups tasks into board columns. Empty columns are kept so the board's shape stays
 * stable while tasks move, which keeps a card's position meaningful.
 */
export function boardColumns(tasks: readonly TeamTask[]): Column[] {
  const byColumn = new Map<ColumnId, TeamTask[]>();
  for (const task of tasks) {
    const id = columnId(task.status);
    const list = byColumn.get(id);
    if (list === undefined) byColumn.set(id, [task]);
    else list.push(task);
  }
  return (Object.keys(COLUMN_TITLES) as ColumnId[]).map((id) => ({
    id,
    title: COLUMN_TITLES[id],
    tasks: byColumn.get(id) ?? [],
  }));
}

const STATUS_LABELS: Record<TeamTaskStatus, string> = {
  pending: "Waiting",
  ready: "Ready",
  running: "Working",
  awaiting_judge: "Awaiting judge",
  judging: "Judging",
  awaiting_review: "Awaiting review",
  in_review: "In review",
  reviewed: "Reviewed",
  passed: "Passed",
  merging: "Merging",
  merged: "Merged",
  failed: "Failed",
  escalated: "Needs you",
  skipped: "Skipped",
  cancelled: "Cancelled",
};

/** A short human label for a task status. */
export function taskStatusLabel(status: TeamTaskStatus): string {
  return STATUS_LABELS[status];
}

/** The five phases a run moves through; gates sit between them. */
export type Phase = "plan" | "work" | "integrate" | "review" | "finish";

export interface PhaseState {
  phase: Phase;
  label: string;
  state: "done" | "active" | "attention" | "todo";
}

export function phases(status: TeamRunStatus): PhaseState[] {
  const order: Phase[] = ["plan", "work", "integrate", "review", "finish"];
  const labels: Record<Phase, string> = {
    plan: "Plan",
    work: "Build",
    integrate: "Integrate",
    review: "Verify",
    finish: "Finish",
  };
  const position = PHASE_OF_STATUS[status];
  // A finished run has no active phase; a failed one stops where it stopped.
  const finished = status === "completed";
  const failed = status === "failed" || status === "cancelled";
  return order.map((phase, index) => {
    let state: PhaseState["state"] = "todo";
    if (finished || index < position) state = "done";
    else if (index === position) {
      if (status === "awaiting_plan_approval" || status === "awaiting_final_approval")
        state = "attention";
      else state = failed ? "attention" : "active";
    }
    return { phase, label: labels[phase], state };
  });
}

/** Which phase each run status sits in. Gates are at the start (plan) and end (finish). */
const PHASE_OF_STATUS: Record<TeamRunStatus, number> = {
  planning: 0,
  awaiting_plan_approval: 0,
  running: 1,
  integrating: 2,
  awaiting_final_approval: 4,
  completed: 4,
  failed: 1,
  cancelled: 1,
};

export function progress(tasks: readonly TeamTask[]): {
  done: number;
  total: number;
  percent: number;
} {
  const settled = (task: TeamTask): boolean =>
    task.status === "merged" || task.status === "skipped" || task.status === "cancelled";
  const done = tasks.filter(settled).length;
  const total = tasks.length;
  return { done, total, percent: total === 0 ? 0 : Math.round((done / total) * 100) };
}

/** Lowest verdict score of the latest review round, or null when a task has no verdicts. */
export function latestScore(task: TeamTask): number | null {
  if (task.verdicts.length === 0) return null;
  const round = Math.max(...task.verdicts.map((verdict) => verdict.round));
  const latest = task.verdicts.filter((verdict) => verdict.round === round);
  return Math.min(...latest.map((verdict) => verdict.score));
}

export function latestIssues(task: TeamTask): TeamTask["verdicts"][number]["issues"] {
  if (task.verdicts.length === 0) return [];
  const round = Math.max(...task.verdicts.map((verdict) => verdict.round));
  return task.verdicts
    .filter((verdict) => verdict.round === round)
    .flatMap((verdict) => verdict.issues);
}

/** True when the run is stopped at a gate where the person must decide. */
export function isAtGate(status: TeamRunStatus): boolean {
  return status === "awaiting_plan_approval" || status === "awaiting_final_approval";
}

/** The count shown on the "Needs you" indicator: escalations plus an open gate. */
export function attentionCount(run: TeamRun, tasks: readonly TeamTask[]): number {
  const escalated = tasks.filter(
    (task) => task.status === "escalated" || task.status === "failed",
  ).length;
  return escalated + (isAtGate(run.status) ? 1 : 0);
}
