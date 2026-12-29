import {
  briefAfterFailure,
  clampPermissionMode,
  type Project,
  type TaskResult,
  type TeamAction,
  type TeamRun,
  type TeamTask,
} from "@chorus/core";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";

import {
  completeWithChanges,
  readOnlyHandoff,
  workerHandoff,
  type ChangeScope,
} from "./teamHandoffs.js";
import type { VariantTracker } from "./teamJudgeRunner.js";
import { withExposure } from "./teamLessons.js";
import type { TeamPersistence } from "./teamPersistence.js";
import type { HandoffRecorderPort, LessonGuidePort, WorkerLessons } from "./teamPorts.js";
import { formatDiffStat } from "./teamPrompts.js";
import { commitIfDirty, describeError, type TeamSessionPool } from "./teamSessionPool.js";
import { isOutOfQuota, type StructuredTurnResult } from "./teamStructuredTurn.js";

type StartWorkerAction = Extract<TeamAction, { type: "start_worker" }>;
type Variant = NonNullable<StartWorkerAction["variant"]>;
type OpenedThread = ReturnType<TeamSessionPool["openAgentThread"]>;

export interface VariantRunnerDeps {
  persistence: TeamPersistence;
  git: WorkspaceGit;
  pool: TeamSessionPool;
  /** Shared with the judge, which reads the finished candidates from it. */
  variants: Map<string, VariantTracker>;
  handoffs: HandoffRecorderPort;
  lessons: LessonGuidePort;
  runResultTurn: (
    run: TeamRun,
    project: Project,
    task: TeamTask,
    opened: OpenedThread,
    brief: string,
    variant: Variant,
    lessons: WorkerLessons,
    signal: AbortSignal,
  ) => Promise<StructuredTurnResult<TaskResult>>;
}

/** The task whose workers all do the same thing, for a judge to compare. */
export interface VariantGroup {
  run: TeamRun;
  project: Project;
  task: TeamTask;
  attempt: number;
  signal: AbortSignal;
}

interface OpenedAttempt {
  opened: OpenedThread;
  /** Null for a proposal, which only reads. */
  worktree: { path: string; branch: string; baseRef: string } | null;
}

/** Runs the attempts of a `best_of_n` and the proposals of a `debate`, up to the judge. */
export class TeamVariantRunner {
  constructor(private readonly deps: VariantRunnerDeps) {}

  dispatch(group: VariantGroup, actions: StartWorkerAction[], onSettled: () => void): void {
    const first = actions[0];
    if (first === undefined) return;
    const { pool } = this.deps;
    const tracker: VariantTracker = {
      mode: first.variant?.mode ?? "attempt",
      expectedCount: first.variant?.of ?? actions.length,
      settledCount: 0,
      candidates: [],
      errors: [],
    };
    this.deps.variants.set(group.task.id, tracker);
    if (first.oneAtATime === true) {
      tracker.isInTurn = true;
      pool.increment("workers", first.assignee.profileId);
      const later = actions.slice(1).map(({ assignee }) => pool.reserve(assignee.profileId));
      pool.track(this.runInTurn(group, actions, later, tracker, onSettled));
      return;
    }
    for (const action of actions) {
      pool.increment("workers", action.assignee.profileId);
      pool.track(
        this.runAttempt(group, action, tracker, null).finally(() => {
          pool.decrement("workers", action.assignee.profileId);
          this.finish(group, tracker);
          onSettled();
        }),
      );
    }
  }

  /** How many attempts at a task have begun and are not over. */
  underWay(taskId: string): number {
    const tracker = this.deps.variants.get(taskId);
    if (tracker === undefined) return 0;
    const left = tracker.expectedCount - tracker.settledCount;
    return tracker.isInTurn ? Math.min(left, 1) : left;
  }

  callOff(taskId: string): void {
    const tracker = this.deps.variants.get(taskId);
    if (tracker !== undefined) tracker.isCalledOff = true;
  }

  /**
   * One attempt after the other in a single slot, which is held from the first to the last so that
   * no other work gets between them. All folders are made first, so they start from the same commit.
   * `later` gives up the accounts reserved for those after the first.
   */
  private async runInTurn(
    group: VariantGroup,
    actions: readonly StartWorkerAction[],
    later: ReadonlyArray<() => void>,
    tracker: VariantTracker,
    onSettled: () => void,
  ): Promise<void> {
    const { pool } = this.deps;
    const ready: Array<OpenedAttempt | null> = [];
    for (const action of actions) {
      // One that could not be made is tried again in its turn, where a failure is reported.
      ready.push(await this.openAttempt(group, action).catch(() => null));
    }
    for (const [index, action] of actions.entries()) {
      try {
        const attempt = ready[index] ?? null;
        if (tracker.isCalledOff) await this.leaveOut(group, action, tracker, attempt);
        else await this.runAttempt(group, action, tracker, attempt);
      } finally {
        const next = group.signal.aborted ? undefined : actions[index + 1];
        if (next === undefined) {
          for (const giveUp of later) giveUp();
        } else {
          later[index]?.();
          pool.increment("workers", next.assignee.profileId);
        }
        pool.decrement("workers", action.assignee.profileId);
        this.finish(group, tracker);
        onSettled();
      }
      if (group.signal.aborted) return;
    }
  }

  private async leaveOut(
    { project }: VariantGroup,
    { variant }: StartWorkerAction,
    tracker: VariantTracker,
    ready: OpenedAttempt | null,
  ): Promise<void> {
    if (variant !== null) tracker.errors.push(`${labelOf(variant)}: not started`);
    if (ready !== null) await this.discard(project, ready);
  }

  private async openAttempt(
    { run, project, task, attempt, signal }: VariantGroup,
    { assignee, variant }: StartWorkerAction,
  ): Promise<OpenedAttempt | null> {
    if (variant === null || signal.aborted) return null;
    const isProposal = variant.mode === "proposal";
    const worktree = isProposal
      ? null
      : await this.deps.pool.createWorkerWorktree(
          run,
          project,
          task,
          `v${variant.index + 1}-a${attempt}`,
          `-v${variant.index + 1}`,
        );
    const discardFolder = async (): Promise<void> => {
      if (worktree !== null) {
        await this.deps.pool.removeWorktreeSafely(project.path, worktree.path);
      }
    };
    if (signal.aborted) {
      await discardFolder();
      return null;
    }
    try {
      const opened = this.deps.pool.openAgentThread({
        runId: run.id,
        projectId: project.id,
        taskId: task.id,
        role: "worker",
        title: titleOf(task, variant),
        modelRef: assignee,
        mode: isProposal ? "plan" : clampPermissionMode("full", project.defaultMode),
        worktree,
      });
      this.deps.persistence.updateTask(run.id, task.id, (current) => ({
        ...current,
        workerThreadIds: [...current.workerThreadIds, opened.thread.id],
      }));
      return { opened, worktree };
    } catch (error) {
      await discardFolder();
      throw error;
    }
  }

  private async runAttempt(
    group: VariantGroup,
    action: StartWorkerAction,
    tracker: VariantTracker,
    ready: OpenedAttempt | null,
  ): Promise<void> {
    const { run, project, task, signal } = group;
    const { variant, assignee } = action;
    if (variant === null || signal.aborted) return;
    const isProposal = variant.mode === "proposal";
    const label = labelOf(variant);
    const title = titleOf(task, variant);
    const handoff = this.deps.handoffs.open(
      isProposal
        ? readOnlyHandoff(task, assignee, "thinker", title)
        : workerHandoff(task, assignee, title),
    );
    let scope: ChangeScope | null = null;
    let attempt = ready;
    try {
      attempt ??= await this.openAttempt(group, action);
      if (attempt === null) return;
      const { opened, worktree } = attempt;
      const threadId = opened.thread.id;
      if (worktree !== null) scope = { cwd: worktree.path, ref: worktree.baseRef };
      const lessons = this.deps.lessons.forWorker({
        run,
        task,
        attempt: isProposal ? "proposal" : variant.index,
      });
      this.deps.persistence.updateTask(run.id, task.id, (current) => ({
        ...current,
        lessons: withExposure(current.lessons, threadId, lessons),
      }));
      const outcome = await this.deps.runResultTurn(
        run,
        project,
        task,
        opened,
        briefAfterFailure(task.planned.brief, task.priorAttempt, false),
        variant,
        lessons,
        signal,
      );
      if (!outcome.ok) {
        if (!signal.aborted) {
          tracker.errors.push(`${label}: ${outcome.reason}`);
          tracker.isCutOff ||= isOutOfQuota(outcome);
          if (outcome.unusableReply !== true) this.forgetExposure(run.id, task.id, threadId);
        }
        scope = null;
        await this.discard(project, attempt);
        return;
      }
      let diffStat = "";
      if (worktree !== null) {
        await commitIfDirty(
          this.deps.git,
          worktree.path,
          `team(${run.id}): ${task.planned.id} attempt ${label}`,
        );
        diffStat = formatDiffStat(
          await this.deps.git.diffStat(worktree.path, worktree.baseRef, "worktree"),
        );
      } else {
        await this.deps.pool.closeThread(threadId);
      }
      tracker.candidates.push({
        label,
        index: variant.index,
        threadId,
        worktreePath: worktree?.path ?? null,
        branch: worktree?.branch ?? null,
        assignee,
        result: outcome.value,
        diffStat,
        baseRef: worktree?.baseRef ?? null,
      });
      // A candidate that keeps its worktree waits for the judge without holding its process.
      if (worktree !== null) await this.deps.pool.restThread(threadId);
    } catch (error) {
      tracker.errors.push(`${label}: ${describeError(error)}`);
      if (attempt !== null) {
        this.forgetExposure(run.id, task.id, attempt.opened.thread.id);
        scope = null;
        await this.discard(project, attempt);
      }
    } finally {
      await completeWithChanges(handoff, this.deps.git, scope);
    }
  }

  private async discard(project: Project, { opened, worktree }: OpenedAttempt): Promise<void> {
    await this.deps.pool.closeThread(opened.thread.id);
    if (worktree !== null) {
      await this.deps.pool.removeWorktreeSafely(project.path, worktree.path);
    }
  }

  /** An attempt that something other than its own reply ended is no contestant in a trial. */
  private forgetExposure(runId: string, taskId: string, threadId: string): void {
    const { persistence } = this.deps;
    persistence.note(() =>
      persistence.updateTask(runId, taskId, (current) => ({
        ...current,
        lessons: current.lessons?.filter((entry) => entry.threadId !== threadId),
      })),
    );
  }

  private finish({ run, task, signal }: VariantGroup, tracker: VariantTracker): void {
    const runId = run.id;
    const taskId = task.id;
    tracker.settledCount += 1;
    if (tracker.settledCount < tracker.expectedCount || signal.aborted) return;
    if (this.deps.variants.get(taskId) !== tracker) return;
    tracker.candidates.sort((a, b) => a.index - b.index);
    if (tracker.candidates.length === 0) {
      this.deps.variants.delete(taskId);
      if (tracker.isCutOff === true) {
        // Attempts start clean, so there is nothing to go on from once an account has quota.
        this.deps.persistence.postSystem(
          runId,
          `Every attempt at "${task.planned.id}" ended (${tracker.errors.join("; ")}). They start again when their accounts have quota.`,
        );
        this.deps.pool.endPhase(runId, taskId, (current) => ({ ...current, status: "ready" }));
        return;
      }
      this.deps.pool.escalateTask(
        runId,
        taskId,
        `All ${tracker.mode} workers failed: ${tracker.errors.join("; ")}`,
      );
      return;
    }
    if (tracker.mode === "attempt" && tracker.candidates.length === 1) {
      const sole = tracker.candidates[0]!;
      this.deps.variants.delete(taskId);
      this.deps.persistence.postSystem(
        runId,
        `Only attempt ${sole.label} completed for task "${taskId}"; sending it directly to review.`,
      );
      this.deps.pool.endPhase(runId, taskId, (current) => ({
        ...current,
        activeThreadId: sole.threadId,
        branch: sole.branch,
        assignee: sole.assignee,
        result: sole.result,
        status: "awaiting_review",
      }));
      return;
    }
    this.deps.pool.endPhase(runId, taskId, (current) => ({
      ...current,
      status: "awaiting_judge",
      candidateProfileIds: [...new Set(tracker.candidates.map((c) => c.assignee.profileId))],
    }));
  }
}

function labelOf(variant: Variant): string {
  return String.fromCharCode(65 + variant.index);
}

function titleOf(task: TeamTask, variant: Variant): string {
  const kind = variant.mode === "proposal" ? "Proposal" : "Attempt";
  return `${kind} ${labelOf(variant)}: ${task.planned.title}`;
}
