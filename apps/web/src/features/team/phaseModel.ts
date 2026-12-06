import type { TeamRun, TeamRunStatus, TeamTask } from "@chorus/core";

export type Phase = "plan" | "execute" | "integrate" | "final";

export interface PhaseState {
  phase: Phase;
  label: string;
  state: "done" | "active" | "attention" | "todo";
  sub?: string;
  srState: string;
}

export interface RunStatusMeta {
  label: string;
  badge: "accent" | "success" | "warning" | "danger" | undefined;
  live: boolean;
}

export const RUN_STATUS_META: Record<TeamRunStatus, RunStatusMeta> = {
  planning: { label: "Planning", badge: "accent", live: true },
  awaiting_plan_approval: { label: "Needs your approval", badge: "warning", live: false },
  running: { label: "Running", badge: "accent", live: true },
  integrating: { label: "Integrating", badge: "accent", live: true },
  awaiting_final_approval: { label: "Ready to merge", badge: "success", live: false },
  completed: { label: "Completed", badge: "success", live: false },
  failed: { label: "Failed", badge: "danger", live: false },
  cancelled: { label: "Cancelled", badge: undefined, live: false },
};

const PHASE_ORDER: readonly { phase: Phase; label: string }[] = [
  { phase: "plan", label: "Plan" },
  { phase: "execute", label: "Execute" },
  { phase: "integrate", label: "Integrate" },
  { phase: "final", label: "Final approval" },
];

const SETTLED_TASK = new Set<TeamTask["status"]>(["merged", "skipped", "cancelled"]);

function stoppedIndex(
  run?: Pick<TeamRun, "plan" | "summary">,
  tasks?: readonly TeamTask[],
): number {
  if (run?.summary !== null && run?.summary !== undefined) return 3;
  if (tasks && tasks.length > 0 && tasks.every((task) => SETTLED_TASK.has(task.status))) return 2;
  if (run?.plan !== null && run?.plan !== undefined) return 1;
  return 0;
}

/** True when the run is stopped at a gate where the person must decide. */
export function isAtGate(status: TeamRunStatus): boolean {
  return status === "awaiting_plan_approval" || status === "awaiting_final_approval";
}

/**
 * Maps a run status to the 4 Studio phases (Plan, Execute, Integrate, Final approval)
 * so every phase is reachable and carries clear screen-reader state text.
 */
export function phases(
  status: TeamRunStatus,
  context?: {
    run?: Pick<TeamRun, "plan" | "summary">;
    tasks?: readonly TeamTask[];
  },
): PhaseState[] {
  const tasks = context?.tasks ?? [];
  const merged = tasks.filter((task) => task.status === "merged").length;
  const total = tasks.length;

  let position: number;
  switch (status) {
    case "planning":
    case "awaiting_plan_approval":
      position = 0;
      break;
    case "running":
      position = 1;
      break;
    case "integrating":
      position = 2;
      break;
    case "awaiting_final_approval":
    case "completed":
      position = 3;
      break;
    case "failed":
    case "cancelled":
      position = stoppedIndex(context?.run, tasks);
      break;
  }

  const completed = status === "completed";
  const halted = status === "failed" || status === "cancelled";

  return PHASE_ORDER.map(({ phase, label }, index) => {
    let state: PhaseState["state"] = "todo";
    let srState = "upcoming";
    let sub: string | undefined;

    if (completed || index < position) {
      state = "done";
      srState = "completed";
      if (phase === "execute" && total > 0) sub = `${merged} of ${total} merged`;
      if (phase === "integrate") sub = "checks passed";
    } else if (index === position) {
      if (status === "awaiting_plan_approval" || status === "awaiting_final_approval") {
        state = "attention";
        srState = "needs approval";
        sub = "waiting for you";
      } else if (halted) {
        state = "attention";
        srState = status;
        sub = status === "failed" ? "failed" : "cancelled";
      } else {
        state = "active";
        srState = "current";
        if (phase === "plan") sub = "drafting";
        else if (phase === "execute" && total > 0) sub = `${merged} of ${total} merged`;
        else if (phase === "integrate") sub = "running checks";
      }
    }

    return { phase, label, state, sub, srState };
  });
}

/** Screen-reader live announcement when a run reaches a human approval gate. */
export function gateAnnouncement(status: TeamRunStatus): string {
  if (status === "awaiting_plan_approval") return "Plan is ready for your approval.";
  if (status === "awaiting_final_approval") return "Team run is ready for final approval.";
  return "";
}

/** Tabular MM:SS or H:MM:SS elapsed clock between createdAt and endAt (or now). */
export function formatElapsed(createdAt: string, endAt: string | null, now = Date.now()): string {
  const start = Date.parse(createdAt);
  if (Number.isNaN(start)) return "00:00";
  const end = endAt !== null ? Date.parse(endAt) : now;
  const elapsedSeconds = Math.max(0, Math.floor(((Number.isNaN(end) ? now : end) - start) / 1000));
  const hours = Math.floor(elapsedSeconds / 3600);
  const minutes = Math.floor((elapsedSeconds % 3600) / 60);
  const seconds = elapsedSeconds % 60;
  const pad = (value: number) => String(value).padStart(2, "0");
  if (hours > 0) return `${hours}:${pad(minutes)}:${pad(seconds)}`;
  return `${pad(minutes)}:${pad(seconds)}`;
}

/** The count shown on the "Needs you" indicator: escalations plus an open gate. */
export function attentionCount(run: TeamRun, tasks: readonly TeamTask[]): number {
  const escalated = tasks.filter(
    (task) => task.status === "escalated" || task.status === "failed",
  ).length;
  return escalated + (isAtGate(run.status) ? 1 : 0);
}
