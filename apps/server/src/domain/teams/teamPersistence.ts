import { randomUUID } from "node:crypto";

import {
  isNoChangeVerdict,
  isReviewCandidate,
  NotFoundError,
  PreferencesSchema,
  TeamOptionsSchema,
  ValidationError,
  type ModelRef,
  type PriorAttempt,
  type ProviderEntry,
  type RoutingContext,
  type ShellEvent,
  type TeamEvent,
  type TeamMessage,
  type TeamOptions,
  type TeamPlan,
  type TeamRun,
  type TeamTask,
  type TeamTaskStatus,
} from "@chorus/core";

import type { Store, StoreWriter } from "@/domain/persistence/store.js";
import type { UnitOfWork } from "@/domain/streams/unitOfWork.js";

export interface ActiveRoleCounts {
  workers: Record<string, number>;
  reviewers: Record<string, number>;
  judges: Record<string, number>;
  merging: boolean;
}

const TERMINAL_TASK_STATUSES: ReadonlySet<TeamTaskStatus> = new Set([
  "merged",
  "failed",
  "skipped",
  "cancelled",
]);

export function buildRoutingContext(
  entries: readonly ProviderEntry[],
  activeSessions: Record<string, number>,
  cutoffPercent: number,
): RoutingContext {
  const quota: RoutingContext["quota"] = {};
  const profiles: RoutingContext["profiles"] = [];
  for (const entry of entries) {
    profiles.push({
      profile: entry.profile,
      capabilities: entry.capabilities,
      models: entry.status?.models,
    });
    quota[entry.profile.id] = entry.quota;
  }
  return { profiles, quota, activeSessions: { ...activeSessions }, cutoffPercent };
}

/** Transactional persistence and stream emission helpers for team runs, tasks and messages. */
export class TeamPersistence {
  readonly clock: () => string;
  readonly idGenerator: () => string;

  constructor(
    private readonly store: Store,
    private readonly unitOfWork: UnitOfWork,
    options: { clock?: () => string; idGenerator?: () => string } = {},
  ) {
    this.clock = options.clock ?? (() => new Date().toISOString());
    this.idGenerator = options.idGenerator ?? (() => randomUUID());
  }

  saveRun(run: TeamRun): TeamRun {
    this.unitOfWork.run((tx) => {
      tx.putTeamRun(run);
      emitRunUpsert(tx, run);
    });
    return run;
  }

  updateRun(runId: string, mutate: (run: TeamRun) => TeamRun): TeamRun | null {
    return this.unitOfWork.run((tx) => {
      const current = tx.getTeamRun(runId);
      if (current === null) return null;
      const next: TeamRun = { ...mutate(current), updatedAt: this.clock() };
      tx.putTeamRun(next);
      emitRunUpsert(tx, next);
      return next;
    });
  }

  saveTask(task: TeamTask): TeamTask {
    this.unitOfWork.run((tx) => {
      tx.putTeamTask(task);
      emitTaskUpsert(tx, task);
    });
    return task;
  }

  updateTask(runId: string, taskId: string, mutate: (task: TeamTask) => TeamTask): TeamTask | null {
    return this.unitOfWork.run((tx) => {
      const current = tx.listTeamTasks(runId).find((entry) => entry.id === taskId);
      if (current === undefined) return null;
      const next: TeamTask = { ...mutate(current), updatedAt: this.clock() };
      tx.putTeamTask(next);
      emitTaskUpsert(tx, next);
      return next;
    });
  }

  postMessage(runId: string, from: TeamMessage["from"], to: string, text: string): TeamMessage {
    const trimmed = text.trim();
    const safeText = trimmed === "" ? "(empty)" : trimmed.slice(0, 20_000);
    const message: TeamMessage = {
      id: this.idGenerator(),
      runId,
      from,
      to,
      text: safeText,
      at: this.clock(),
    };
    const event: TeamEvent = { type: "message.added", message };
    this.unitOfWork.run((tx) => {
      tx.putTeamMessage(message);
      tx.appendEvent(`team:${runId}`, event);
    });
    return message;
  }

  postSystem(runId: string, text: string, to = "all"): TeamMessage {
    return this.postMessage(runId, { role: "system", label: "Uriel", threadId: null }, to, text);
  }

  /**
   * Synchronizes the store's tasks with `plan` in one transaction along with `runUpdate`:
   * creates/updates planned tasks and cancels removed non-terminal tasks so stale rows never block
   * the scheduler. Preserves already-merged unchanged tasks by default whenever prior tasks exist.
   */
  applyPlan(
    runId: string,
    plan: TeamPlan,
    runUpdate: (run: TeamRun) => TeamRun,
    options: { preserveMerged?: boolean } = {},
  ): { run: TeamRun; tasks: TeamTask[] } | null {
    const now = this.clock();
    return this.unitOfWork.run((tx) => {
      const currentRun = tx.getTeamRun(runId);
      if (currentRun === null) return null;

      const existing = tx.listTeamTasks(runId);
      const preserveMerged = options.preserveMerged ?? existing.length > 0;
      const byId = new Map(existing.map((task) => [task.id, task]));
      const plannedIds = new Set(plan.tasks.map((task) => task.id));
      const updatedTasks: TeamTask[] = [];

      for (const oldTask of existing) {
        if (plannedIds.has(oldTask.id) || TERMINAL_TASK_STATUSES.has(oldTask.status)) continue;
        const cancelled: TeamTask = { ...oldTask, status: "cancelled", updatedAt: now };
        tx.putTeamTask(cancelled);
        emitTaskUpsert(tx, cancelled);
      }

      for (const planned of plan.tasks) {
        const prior = byId.get(planned.id);
        const keepMerged =
          preserveMerged &&
          prior !== undefined &&
          prior.status === "merged" &&
          authoredBrief(prior.planned.brief) === planned.brief &&
          prior.planned.topology === planned.topology &&
          JSON.stringify(prior.planned.stages ?? null) === JSON.stringify(planned.stages ?? null) &&
          JSON.stringify(prior.planned.acceptance) === JSON.stringify(planned.acceptance);

        const nextTask: TeamTask = keepMerged
          ? { ...prior, planned, updatedAt: now }
          : {
              runId,
              id: planned.id,
              planned,
              status: "pending",
              assignee: prior?.assignee ?? null,
              workerThreadIds: prior?.workerThreadIds ?? [],
              activeThreadId: null,
              branch: null,
              attempts: 0,
              reviewRound: 0,
              result: null,
              verdicts: [],
              escalation: null,
              updatedAt: now,
            };
        tx.putTeamTask(nextTask);
        emitTaskUpsert(tx, nextTask);
        updatedTasks.push(nextTask);
      }

      const nextRun: TeamRun = { ...runUpdate(currentRun), plan, updatedAt: now };
      tx.putTeamRun(nextRun);
      emitRunUpsert(tx, nextRun);
      return { run: nextRun, tasks: updatedTasks };
    });
  }

  getRun(runId: string): TeamRun | null {
    return this.store.getTeamRun(runId);
  }

  requireRun(runId: string): TeamRun {
    const run = this.getRun(runId);
    if (run === null) throw new NotFoundError("team run", runId);
    return run;
  }

  listTasks(runId: string): TeamTask[] {
    return this.store.listTeamTasks(runId);
  }

  requireTask(runId: string, taskId: string): TeamTask {
    const task = this.listTasks(runId).find((entry) => entry.id === taskId);
    if (task === undefined) throw new NotFoundError("team task", taskId);
    return task;
  }

  /** Resets in-flight tasks after an unexpected server restart; returns true if a merge was in progress. */
  resetInterruptedTasks(run: TeamRun, routing: RoutingContext, maxRecoveryAttempts = 2): boolean {
    let hadMerging = false;
    const now = this.clock();
    this.unitOfWork.run((tx) => {
      for (const task of tx.listTeamTasks(run.id)) {
        let next: TeamTask | null = null;
        if (task.status === "merging") hadMerging = true;
        if (run.options.reviewersPerTask > 0 && needsFreshReview(task, routing)) {
          next = { ...task, status: "awaiting_review", updatedAt: now };
        } else if (task.planned.topology === "pipeline" && task.status === "running") {
          next = resumePipelineTask(task, maxRecoveryAttempts, now);
        } else if (
          task.status === "running" ||
          task.status === "awaiting_judge" ||
          task.status === "judging"
        ) {
          next =
            task.attempts < maxRecoveryAttempts
              ? {
                  ...task,
                  status: "ready",
                  activeThreadId: null,
                  branch: null,
                  result: null,
                  verdicts: [],
                  reviewRound: 0,
                  reviewedCommit: undefined,
                  escalation: null,
                  updatedAt: now,
                }
              : {
                  ...task,
                  status: "escalated",
                  escalation: "Interrupted by server restart after repeated attempts",
                  updatedAt: now,
                };
        } else if (task.status === "in_review") {
          const priorRound = Math.max(0, task.reviewRound - 1);
          next = {
            ...task,
            status: "awaiting_review",
            reviewRound: priorRound,
            verdicts: task.verdicts.filter((verdict) => verdict.round <= priorRound),
            updatedAt: now,
          };
        } else if (task.status === "merging") {
          next = { ...task, status: "passed", updatedAt: now };
        }
        if (next !== null) {
          tx.putTeamTask(next);
          emitTaskUpsert(tx, next);
        }
      }
    });
    return hadMerging;
  }

  resetTaskForRetry(
    runId: string,
    taskId: string,
    note: string,
    priorAttempt?: PriorAttempt,
  ): boolean {
    const byPlanned = new Map(this.listTasks(runId).map((t) => [t.planned.id, t]));
    const task = this.listTasks(runId).find((entry) => entry.id === taskId);
    if (task === undefined) return false;
    const depsSettled = task.planned.dependsOn.every((depId) => {
      const st = byPlanned.get(depId)?.status;
      return st === "merged" || st === "skipped";
    });
    const trimmedNote = note.trim();
    const progress = task.pipeline;
    const totalStages = task.planned.stages?.length ?? 0;
    const keepStages = canKeepPipelineStages(task);
    const retryFinalStage =
      keepStages &&
      progress !== undefined &&
      totalStages > 0 &&
      progress.completedStages.length >= totalStages;
    const keptStages =
      progress === undefined
        ? []
        : retryFinalStage
          ? progress.completedStages.slice(0, -1)
          : progress.completedStages;
    this.updateTask(runId, taskId, (current) => ({
      ...current,
      planned:
        trimmedNote === ""
          ? current.planned
          : { ...current.planned, brief: withRetryNote(current.planned.brief, trimmedNote) },
      status: depsSettled ? "ready" : "pending",
      attempts: 0,
      reviewedCommit: undefined,
      freshRetry: undefined,
      unmergeable: undefined,
      reviewGap: undefined,
      priorAttempt,
      ...(keepStages && progress !== undefined
        ? {
            pipeline: {
              ...progress,
              completedStages: keptStages,
              currentStageIndex: keptStages.length,
            },
            ...(retryFinalStage
              ? {
                  activeThreadId: null,
                  result: null,
                  verdicts: [],
                  reviewRound: 0,
                }
              : {}),
            escalation: null,
          }
        : {
            activeThreadId: null,
            branch: null,
            result: null,
            verdicts: [],
            reviewRound: 0,
            escalation: null,
            pipeline: undefined,
          }),
    }));
    return true;
  }

  cancelRunAndTasks(runId: string): void {
    const now = this.clock();
    this.unitOfWork.run((tx) => {
      for (const task of tx.listTeamTasks(runId)) {
        if (TERMINAL_TASK_STATUSES.has(task.status)) continue;
        const cancelled: TeamTask = {
          ...task,
          status: "cancelled",
          activeThreadId: null,
          updatedAt: now,
        };
        tx.putTeamTask(cancelled);
        emitTaskUpsert(tx, cancelled);
      }
      const latest = tx.getTeamRun(runId);
      if (latest !== null) {
        const cancelledRun: TeamRun = { ...latest, status: "cancelled", updatedAt: now };
        tx.putTeamRun(cancelledRun);
        emitRunUpsert(tx, cancelledRun);
      }
    });
  }

  resolveTeamOptions(
    partial: Partial<TeamOptions> | undefined,
    entries: readonly ProviderEntry[],
  ): TeamOptions {
    const stored = this.store.getValue("preferences", PreferencesSchema);
    const base = stored?.teamDefaults ?? deriveDefaultOptions(entries);
    const merged: Record<string, unknown> = { ...(base ?? {}) };
    if (partial !== undefined) {
      for (const [key, value] of Object.entries(partial)) {
        if (value !== undefined) merged[key] = value;
      }
    }
    const parsed = TeamOptionsSchema.safeParse(merged);
    if (!parsed.success) {
      const msg = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
      throw new ValidationError(`Invalid team options: ${msg}`);
    }
    return parsed.data;
  }
}

/** True when retrying a pipeline task can preserve earlier stage commits in its shared worktree. */
export function canKeepPipelineStages(task: TeamTask): boolean {
  const progress = task.pipeline;
  return (
    task.freshRetry !== true &&
    task.planned.topology === "pipeline" &&
    progress !== undefined &&
    progress.completedStages.length > 0 &&
    !(progress.worktreePath === null && task.branch === null)
  );
}

/**
 * A pipeline task interrupted mid-stage either resumes at the stage it was running, or escalates
 * once its stage has already used up the recovery attempts. When interrupted during a post-stage
 * review send-back, it preserves the final stage thread and returns to `reviewed` so the scheduler
 * re-dispatches the fix turn rather than skipping straight back into review.
 */
function resumePipelineTask(task: TeamTask, maxRecoveryAttempts: number, now: string): TeamTask {
  const progress = task.pipeline;
  const stageIndex = progress?.completedStages.length ?? 0;
  const totalStages = task.planned.stages?.length ?? 0;
  const inReviewSendBack = task.reviewRound > 0 || (totalStages > 0 && stageIndex >= totalStages);
  if (inReviewSendBack) {
    const activeThreadId =
      task.activeThreadId ?? progress?.completedStages.at(-1)?.threadId ?? null;
    return task.attempts < maxRecoveryAttempts
      ? {
          ...task,
          status: "reviewed",
          activeThreadId,
          escalation: null,
          updatedAt: now,
        }
      : {
          ...task,
          status: "escalated",
          activeThreadId,
          escalation: `Interrupted while applying review fixes after ${task.attempts} attempts`,
          updatedAt: now,
        };
  }
  const kept =
    progress === undefined ? {} : { pipeline: { ...progress, currentStageIndex: stageIndex } };
  return task.attempts < maxRecoveryAttempts
    ? {
        ...task,
        status: "ready",
        assignee: stageIndex === 0 ? task.assignee : null,
        activeThreadId: null,
        escalation: null,
        updatedAt: now,
        ...kept,
      }
    : {
        ...task,
        status: "escalated",
        activeThreadId: null,
        escalation: `Interrupted mid-pipeline at stage ${stageIndex + 1} after ${task.attempts} attempts`,
        updatedAt: now,
        ...kept,
      };
}

function needsFreshReview(task: TeamTask, routing: RoutingContext): boolean {
  if (task.status !== "reviewed" && task.status !== "passed" && task.status !== "merging") {
    return false;
  }
  const worker = task.assignee;
  const verdicts = task.verdicts.filter(({ round }) => round === task.reviewRound);
  return (
    worker === null ||
    verdicts.length === 0 ||
    verdicts.some(
      (verdict) =>
        !isNoChangeVerdict(verdict) &&
        (!verdict.independent || !isReviewCandidate(worker, verdict.reviewer, routing)),
    )
  );
}

export function deriveDefaultOptions(entries: readonly ProviderEntry[]): TeamOptions | null {
  const enabled = entries.filter((entry) => entry.profile.enabled);
  const realEnabled = enabled.filter((entry) => entry.profile.kind !== "replay");
  const pool = realEnabled.length > 0 ? realEnabled : enabled;
  const ordered = [
    ...pool.filter((entry) => entry.profile.kind === "claude"),
    ...pool.filter((entry) => entry.profile.kind !== "claude"),
  ];
  const refs: ModelRef[] = ordered.map((entry) => ({
    profileId: entry.profile.id,
    model: entry.status?.models[0]?.id ?? defaultModelForKind(entry.profile.kind),
  }));
  const primary = refs[0];
  if (primary === undefined) return null;
  return {
    conductor: primary,
    routing: { easy: refs, medium: refs, hard: refs, hardest: refs, reviewers: refs, judges: refs },
    maxParallel: 3,
    reviewersPerTask: refs.length >= 2 ? 2 : 1,
    maxReviewRounds: 3,
    passScore: 80,
    requirePlanApproval: true,
    requireFinalApproval: true,
    checkCommand: null,
    usageCutoffPercent: 90,
  };
}

function emitRunUpsert(tx: StoreWriter, run: TeamRun): void {
  const shellEvent: ShellEvent = { type: "team.upserted", run };
  const teamEvent: TeamEvent = { type: "team.upserted", run };
  tx.appendEvent("shell", shellEvent);
  tx.appendEvent(`team:${run.id}`, teamEvent);
}

function emitTaskUpsert(tx: StoreWriter, task: TeamTask): void {
  const event: TeamEvent = { type: "task.upserted", task };
  tx.appendEvent(`team:${task.runId}`, event);
}

const RETRY_NOTE_MARKER = "\n\n## User retry note\n";
const DEBATE_APPROACH_MARKER = "\n\n## Synthesized Approach (from team debate)\n";

/** The user-authored brief without the sections Chorus appends for retries or debate synthesis. */
export function authoredBrief(brief: string): string {
  const cuts = [RETRY_NOTE_MARKER, DEBATE_APPROACH_MARKER]
    .map((marker) => brief.indexOf(marker))
    .filter((at) => at >= 0);
  return cuts.length === 0 ? brief : brief.slice(0, Math.min(...cuts));
}

/** Appends a user retry note as its own section of the brief. */
export function withRetryNote(brief: string, note: string): string {
  const trimmed = note.trim();
  return trimmed === "" ? brief : `${brief}${RETRY_NOTE_MARKER}${trimmed}`;
}

function defaultModelForKind(kind: ProviderEntry["profile"]["kind"]): string {
  switch (kind) {
    case "claude":
      return "claude-sonnet-4-5";
    case "codex":
      return "gpt-5";
    case "acp":
    case "qwen":
    case "hermes":
    case "tui":
      return "default";
    case "replay":
      return "replay-fast";
  }
}
