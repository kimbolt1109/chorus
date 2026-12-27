import type { ProviderEntry, ReviewVerdict, TeamRun, TeamTask, TeamTaskStatus } from "@chorus/core";

/** The four board columns, in the order a task moves through them. */
export type ColumnId = "waiting" | "working" | "review" | "done";

export interface Column {
  id: ColumnId;
  title: string;
  tasks: TeamTask[];
}

export interface AgentTaskGroup {
  key: string;
  profileId: string | null;
  model: string | null;
  label: string;
  tasks: TeamTask[];
}

export interface TaskActionPreconditions {
  canAssign: boolean;
  assignReason: string | null;
  canRetry: boolean;
  retryReason: string | null;
  canSkip: boolean;
  skipReason: string | null;
}

const COLUMN_OF: Record<TeamTaskStatus, ColumnId> = {
  pending: "waiting",
  ready: "waiting",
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

const ASSIGNABLE_STATUSES = new Set<TeamTaskStatus>(["pending", "ready", "escalated", "failed"]);
const NON_SKIPPABLE_STATUSES = new Set<TeamTaskStatus>([
  "merged",
  "skipped",
  "cancelled",
  "running",
  "judging",
  "in_review",
  "merging",
]);

export function columnId(status: TeamTaskStatus): ColumnId {
  return COLUMN_OF[status];
}

/**
 * Groups tasks into the four board columns, preserving empty columns so card positions
 * stay stable as tasks move.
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

/** Groups tasks by assigned provider profile and model for the "By agent" board view. */
export function groupTasksByAgent(
  tasks: readonly TeamTask[],
  providers: readonly ProviderEntry[],
): AgentTaskGroup[] {
  const groups = new Map<string, AgentTaskGroup>();
  for (const task of tasks) {
    const profileId = task.assignee?.profileId ?? null;
    const model = task.assignee?.model ?? null;
    const key = profileId !== null && model !== null ? `${profileId}|${model}` : "__unassigned__";
    const existing = groups.get(key);
    if (existing !== undefined) {
      existing.tasks.push(task);
      continue;
    }
    const provider =
      profileId === null ? undefined : providers.find((entry) => entry.profile.id === profileId);
    const label =
      profileId === null
        ? "Unassigned"
        : `${provider?.profile.label ?? profileId}${model ? ` · ${model}` : ""}`;
    groups.set(key, { key, profileId, model, label, tasks: [task] });
  }
  return [...groups.values()].sort((a, b) => {
    if (a.profileId === null && b.profileId !== null) return 1;
    if (a.profileId !== null && b.profileId === null) return -1;
    return a.label.localeCompare(b.label);
  });
}

/** A short human label for a task status. */
export function taskStatusLabel(status: TeamTaskStatus): string {
  return STATUS_LABELS[status];
}

export function progress(tasks: readonly TeamTask[]): {
  done: number;
  merged: number;
  working: number;
  total: number;
  percent: number;
} {
  const settled = (task: TeamTask): boolean =>
    task.status === "merged" || task.status === "skipped" || task.status === "cancelled";
  const active = (task: TeamTask): boolean =>
    task.status === "running" ||
    task.status === "in_review" ||
    task.status === "judging" ||
    task.status === "merging";
  const done = tasks.filter(settled).length;
  const merged = tasks.filter((task) => task.status === "merged").length;
  const working = tasks.filter(active).length;
  const total = tasks.length;
  return {
    done,
    merged,
    working,
    total,
    percent: total === 0 ? 0 : Math.round((done / total) * 100),
  };
}

/** Latest review round verdicts, lowest score, and issues for a task. */
export function latestReview(task: TeamTask): {
  round: number | null;
  verdicts: ReviewVerdict[];
  score: number | null;
  issues: ReviewVerdict["issues"];
} {
  if (task.verdicts.length === 0) {
    return { round: null, verdicts: [], score: null, issues: [] };
  }
  const round = Math.max(...task.verdicts.map((verdict) => verdict.round));
  const verdicts = task.verdicts.filter((verdict) => verdict.round === round);
  const score = Math.min(...verdicts.map((verdict) => verdict.score));
  const issues = verdicts.flatMap((verdict) => verdict.issues);
  return { round, verdicts, score, issues };
}

/** What the task's agents put to the owner; a pipeline's finished stages count before it is done. */
export function openQuestions(task: TeamTask): string[] {
  const results = task.result
    ? [task.result]
    : (task.pipeline?.completedStages.map((stage) => stage.result) ?? []);
  return results
    .flatMap((result) => result.openQuestions)
    .map((question) => question.trim())
    .filter((question) => question !== "");
}

/**
 * Matches server TeamService preconditions for assigning, retrying, and skipping a task. One whose
 * agent only waits for its provider, or for quota, can be taken from it.
 */
export function taskActionState(run: TeamRun, task: TeamTask): TaskActionPreconditions {
  const runAllowsAssign = run.status === "awaiting_plan_approval" || run.status === "running";
  const isWaiting = task.outage !== undefined || task.parked !== undefined;
  const canChangeHands =
    task.outage !== undefined ||
    ASSIGNABLE_STATUSES.has(task.status) ||
    (task.parked !== undefined && task.status === "reviewed" && task.planned.topology === "solo");
  const canAssign = runAllowsAssign && canChangeHands;
  const assignReason = canAssign
    ? null
    : !runAllowsAssign
      ? `Reassignment is only available while planning approval is pending or the run is active.`
      : `Cannot reassign a task while its status is "${taskStatusLabel(task.status)}".`;

  const canRetry =
    run.status === "running" &&
    (isWaiting || task.status === "escalated" || task.status === "failed");
  const retryReason = canRetry
    ? null
    : run.status !== "running"
      ? "Retrying is only available while the team run is running."
      : "Only failed or escalated tasks can be retried.";

  const canSkip =
    run.status === "running" && (isWaiting || !NON_SKIPPABLE_STATUSES.has(task.status));
  const skipReason = canSkip
    ? null
    : run.status !== "running"
      ? "Skipping is only available while the team run is running."
      : task.status === "merged" || task.status === "skipped" || task.status === "cancelled"
        ? `This task is already ${taskStatusLabel(task.status).toLowerCase()}.`
        : "Wait for active work or review to finish before skipping this task.";

  return { canAssign, assignReason, canRetry, retryReason, canSkip, skipReason };
}
