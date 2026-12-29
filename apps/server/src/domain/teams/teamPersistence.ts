import { randomUUID } from "node:crypto";

import {
  NEW_USAGE_LIMIT,
  NotFoundError,
  PreferencesSchema,
  TeamOptionsSchema,
  ValidationError,
  type LimitHit,
  type ModelRef,
  type PermissionMode,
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
import { teamRunForClients } from "@/domain/streams/sentTeamRuns.js";
import type { UnitOfWork } from "@/domain/streams/unitOfWork.js";
import { getLogger, type Logger } from "@/lib/logger.js";

import { LateTeamWrites } from "./lateTeamWrites.js";

export interface ActiveRoleCounts {
  workers: Record<string, number>;
  reviewers: Record<string, number>;
  judges: Record<string, number>;
  merging: boolean;
  checkingReview?: boolean;
}

/** A task that moves on waits for no quota any more, and no longer has the reason it escalated for. */
function withoutOldMarks(before: TeamTask, after: TeamTask): TeamTask {
  if (after.status === before.status) return after;
  const { escalationCode, checkLeft } =
    after.status === "escalated" ? after : { escalationCode: undefined, checkLeft: undefined };
  // Its owner wants it tried again, so its waits are counted anew.
  const parkCount = before.status === "escalated" ? undefined : after.parkCount;
  return { ...after, parked: undefined, parkCount, escalationCode, checkLeft };
}

/** A task nobody wants any more; it waits for nothing. */
function cancelledTask(task: TeamTask, updatedAt: string): TeamTask {
  const marks = { parked: undefined, parkCount: undefined, outage: undefined };
  return { ...task, ...marks, status: "cancelled", updatedAt };
}

/** How far back in a run a message to deliver or to change is looked for. */
export const MESSAGES_SEARCHED = 1_000;

const TERMINAL_TASK_STATUSES: ReadonlySet<TeamTaskStatus> = new Set([
  "merged",
  "failed",
  "skipped",
  "cancelled",
]);

export interface RoutingFacts {
  entries: readonly ProviderEntry[];
  /** Milliseconds since 1970. */
  now: number;
  /** What the run may use of each account. */
  options: Pick<TeamOptions, "usageCutoffPercent" | "usageReserve">;
  activeSessions?: Record<string, number>;
  workerMode?: PermissionMode;
  accounts?: AccountStates;
}

/** What turns have shown of the accounts, beyond the quota they report. */
export interface AccountStates {
  /** Accounts whose provider does not answer. */
  unreachable: () => readonly string[];
  /** Usage limits that turns ran into. */
  limits: () => readonly LimitHit[];
}

export function buildRoutingContext(facts: RoutingFacts): RoutingContext {
  const { entries, now, options, activeSessions = {}, workerMode, accounts } = facts;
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
  return {
    profiles,
    quota,
    activeSessions: { ...activeSessions },
    cutoffPercent: options.usageCutoffPercent,
    usageReserve: options.usageReserve,
    now,
    limits: accounts?.limits(),
    workerMode,
    unreachable: accounts?.unreachable(),
  };
}

/** What stays on a task that starts over without the owner having asked for it. */
export type KeptOnRetry = Pick<TeamTask, "restarts" | "cutOffRound" | "approach">;

/** Transactional persistence and stream emission helpers for team runs, tasks and messages. */
export class TeamPersistence {
  readonly clock: () => string;
  readonly idGenerator: () => string;
  private readonly logger: Logger;
  private readonly late: LateTeamWrites;

  constructor(
    private readonly store: Store,
    private readonly unitOfWork: UnitOfWork,
    options: { clock?: () => string; idGenerator?: () => string; logger?: Logger } = {},
  ) {
    this.clock = options.clock ?? (() => new Date().toISOString());
    this.idGenerator = options.idGenerator ?? (() => randomUUID());
    this.logger = options.logger ?? getLogger("teams.persistence");
    this.late = new LateTeamWrites(this.logger);
  }

  /**
   * Makes a write that nobody would make again: at once, or as soon as a store that refuses it takes
   * it, unless `signal` aborts first. See `LateTeamWrites`.
   */
  insist<T>(write: () => T, signal?: AbortSignal): Promise<T> {
    return this.late.make(write, signal);
  }

  /** The same for a write that nobody waits for, and that is not worth ending anything for. */
  note(write: () => unknown): void {
    this.late.make(write).catch((error: unknown) => {
      this.logger.warn("could not note something about a team run", { error });
    });
  }

  /** Makes the writes that are still kept one last time. */
  close(): void {
    this.late.stop();
  }

  /** The time in milliseconds since 1970. */
  now(): number {
    return Date.parse(this.clock());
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
      const next: TeamTask = {
        ...withoutOldMarks(current, mutate(current)),
        updatedAt: this.clock(),
      };
      tx.putTeamTask(next);
      emitTaskUpsert(tx, next);
      return next;
    });
  }

  postMessage(
    runId: string,
    from: TeamMessage["from"],
    to: string,
    text: string,
    given: Pick<TeamMessage, "deliveredTo"> = {},
  ): TeamMessage {
    const trimmed = text.trim();
    const safeText = trimmed === "" ? "(empty)" : trimmed.slice(0, 20_000);
    const message: TeamMessage = {
      id: this.idGenerator(),
      runId,
      from,
      to,
      text: safeText,
      at: this.clock(),
      ...given,
    };
    const event: TeamEvent = { type: "message.added", message };
    this.unitOfWork.run((tx) => {
      tx.putTeamMessage(message);
      tx.appendEvent(`team:${runId}`, event);
    });
    return message;
  }

  /** Changes the messages with these ids, of those the run still lists. */
  updateMessages(
    runId: string,
    ids: readonly string[],
    mutate: (message: TeamMessage) => TeamMessage,
  ): void {
    this.unitOfWork.run((tx) => {
      for (const message of tx.listTeamMessages(runId, { limit: MESSAGES_SEARCHED })) {
        if (!ids.includes(message.id)) continue;
        const next = mutate(message);
        tx.putTeamMessage(next);
        const event: TeamEvent = { type: "message.added", message: next };
        tx.appendEvent(`team:${runId}`, event);
      }
    });
  }

  postSystem(runId: string, text: string, to = "all"): void {
    const from = { role: "system" as const, label: "Uriel", threadId: null };
    this.note(() => this.postMessage(runId, from, to, text));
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
        const cancelled = cancelledTask(oldTask, now);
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

  /**
   * Throws when a stored task of the run cannot be read. Lists leave such a task out, and a run that
   * goes on without it would end as if its work had never been planned.
   */
  assertTasksReadable(runId: string): void {
    this.store.transaction((tx) => tx.listTeamTasks(runId));
  }

  listTasks(runId: string): TeamTask[] {
    return this.store.listTeamTasks(runId);
  }

  requireTask(runId: string, taskId: string): TeamTask {
    const task = this.listTasks(runId).find((entry) => entry.id === taskId);
    if (task === undefined) throw new NotFoundError("team task", taskId);
    return task;
  }

  resetTaskForRetry(
    runId: string,
    taskId: string,
    note: string,
    priorAttempt?: PriorAttempt,
    kept: KeptOnRetry = {},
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
    const keepsReview = priorAttempt?.keepsReview === true;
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
      restarts: kept.restarts,
      cutOffRound: kept.cutOffRound,
      reviewedCommit: undefined,
      changed: undefined,
      freshRetry: undefined,
      unmergeable: undefined,
      reviewGap: undefined,
      mergeGap: undefined,
      priorAttempt,
      cutOffThreadId: undefined,
      approach: kept.approach,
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
            ...(keepsReview ? {} : { verdicts: [], reviewRound: 0 }),
            escalation: null,
            pipeline: undefined,
          }),
    }));
    return true;
  }

  /** Lists through the store, so a task that cannot be read does not keep the run going. */
  cancelRunAndTasks(runId: string): void {
    const now = this.clock();
    this.unitOfWork.run((tx) => {
      for (const task of this.store.listTeamTasks(runId)) {
        if (TERMINAL_TASK_STATUSES.has(task.status)) continue;
        const cancelled = { ...cancelledTask(task, now), activeThreadId: null };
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

  /** The team the owner saved in Settings, if any. */
  ownTeamDefaults(): TeamOptions | null {
    return this.store.getValue("preferences", PreferencesSchema)?.teamDefaults ?? null;
  }

  resolveTeamOptions(
    partial: Partial<TeamOptions> | undefined,
    entries: readonly ProviderEntry[],
  ): TeamOptions {
    const base = this.ownTeamDefaults() ?? deriveDefaultOptions(entries);
    const merged: Record<string, unknown> = { ...(base ?? {}) };
    if (partial !== undefined) {
      for (const [key, value] of Object.entries(partial)) {
        if (value !== undefined) merged[key] = value;
      }
      // A number that is asked for is used as it is.
      const { usageCutoffPercent, usageReserve } = partial;
      if (usageCutoffPercent !== undefined && usageReserve === undefined) {
        delete merged.usageReserve;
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
    ...NEW_USAGE_LIMIT,
  };
}

function emitRunUpsert(tx: StoreWriter, stored: TeamRun): void {
  const run = teamRunForClients(stored);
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
