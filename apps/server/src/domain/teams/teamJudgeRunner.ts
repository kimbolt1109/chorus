import {
  buildJudgePrompt,
  JudgeBlockSchema,
  pickAssignee,
  profileHeadroom,
  withSessionReserved,
  workerPreferences,
  type JudgeBlock,
  type ModelRef,
  type Project,
  type RoutingContext,
  type TaskResult,
  type TeamAction,
  type TeamRun,
  type TeamTask,
} from "@chorus/core";

import type { ProviderRegistryPort } from "@/domain/providers/providerPorts.js";
import type { ThreadServicePort } from "@/domain/threads/threadPorts.js";

import { readOnlyHandoff } from "./teamHandoffs.js";
import { buildRoutingContext, type TeamPersistence } from "./teamPersistence.js";
import type { HandoffRecorderPort, HandoffTicket, LessonGuidePort } from "./teamPorts.js";
import { describeError, type TeamSessionPool } from "./teamSessionPool.js";
import { runStructuredTurn } from "./teamStructuredTurn.js";

export interface CandidateRecord {
  label: string;
  index: number;
  threadId: string;
  worktreePath: string | null;
  branch: string | null;
  assignee: ModelRef;
  result: TaskResult;
  diffStat: string;
}

export interface VariantTracker {
  mode: "attempt" | "proposal";
  expectedCount: number;
  settledCount: number;
  candidates: CandidateRecord[];
  errors: string[];
}

export interface ImplementerRequest {
  dirSuffix: string;
  branchTag: string;
  title: string;
  brief: string;
  failPrefix: string;
  signal: AbortSignal;
}

export interface TeamJudgeRunnerDeps {
  persistence: TeamPersistence;
  threads: ThreadServicePort;
  providers: ProviderRegistryPort;
  pool: TeamSessionPool;
  variants: Map<string, VariantTracker>;
  getGlobalActiveSessions: () => Record<string, number>;
  runImplementer: (
    run: TeamRun,
    project: Project,
    task: TeamTask,
    assignee: ModelRef,
    opts: ImplementerRequest,
  ) => Promise<void>;
  /** Records the judge as a GrokBot handoff; omitted means nothing is recorded. */
  handoffs?: HandoffRecorderPort;
  /** Told which attempt won, so a lesson on trial is compared on the same task. */
  lessons?: LessonGuidePort;
}

/** Evaluates `best_of_n` and `debate` candidates, cleans up losers, and dispatches debate implementers. */
export class TeamJudgeRunner {
  constructor(private readonly deps: TeamJudgeRunnerDeps) {}

  dispatchJudge(
    run: TeamRun,
    project: Project,
    task: TeamTask,
    judge: ModelRef,
    signal: AbortSignal,
    onSettled: () => void,
  ): void {
    this.deps.persistence.updateTask(run.id, task.id, (current) => ({
      ...current,
      status: "judging",
      escalation: null,
    }));
    this.deps.pool.increment("judges", judge.profileId);
    this.deps.pool.track(this.runJudgeFlow(run, project, task, judge, signal).finally(onSettled));
  }

  private async runJudgeFlow(
    run: TeamRun,
    project: Project,
    task: TeamTask,
    judge: ModelRef,
    signal: AbortSignal,
  ): Promise<void> {
    let judgeSlotHeld = true;
    let judgeThreadId: string | null = null;
    const releaseJudgeSlot = (): void => {
      if (!judgeSlotHeld) return;
      judgeSlotHeld = false;
      this.deps.pool.decrement("judges", judge.profileId);
    };

    const tracker = this.deps.variants.get(task.id);
    let handoff: HandoffTicket | null = null;
    // The judge has no worktree of its own, so there is nothing to measure its boundary against.
    const finishHandoff = async (): Promise<void> => {
      const open = handoff;
      handoff = null;
      await open?.complete(() => Promise.resolve([]));
    };
    try {
      if (tracker === undefined || tracker.candidates.length === 0) {
        this.deps.pool.escalateTask(
          run.id,
          task.id,
          "No candidates available for judge evaluation",
        );
        return;
      }
      handoff =
        this.deps.handoffs?.open(
          readOnlyHandoff(task, judge, "chair", `Judge candidates: ${task.planned.title}`),
        ) ?? null;

      const mode = tracker.mode === "proposal" ? "debate" : "best_of_n";
      const opened = this.deps.pool.openAgentThread({
        runId: run.id,
        projectId: project.id,
        taskId: task.id,
        role: "judge",
        title: `Judge: ${task.planned.title}`,
        modelRef: judge,
        mode: "plan",
        worktree: null,
      });
      judgeThreadId = opened.thread.id;

      const validLabels = new Set(tracker.candidates.map((c) => c.label));
      const outcome = await runStructuredTurn({
        threads: this.deps.threads,
        threadId: opened.thread.id,
        prompt: buildJudgePrompt({
          task: task.planned,
          mode,
          candidates: tracker.candidates.map((c) => ({
            label: c.label,
            result: c.result,
            diffStat: c.diffStat,
          })),
        }),
        tag: "chorus-judge",
        schema: JudgeBlockSchema,
        mcpServers: opened.mcpServers,
        signal,
        validate: (candidate) => validateJudgeBlock(candidate, validLabels, mode),
      });

      judgeThreadId = null;
      await this.deps.pool.closeThread(opened.thread.id);
      releaseJudgeSlot();
      await finishHandoff();

      if (!outcome.ok) {
        if (!signal.aborted) {
          await this.abortCandidates(
            run.id,
            project.path,
            task.id,
            tracker,
            `Judge failed: ${outcome.reason}`,
          );
        }
        return;
      }
      if (signal.aborted) return;

      const block = outcome.value;
      this.deps.variants.delete(task.id);
      const winner =
        tracker.candidates.find((c) => c.label === block.winner) ?? tracker.candidates[0]!;
      const synthesis = block.synthesis.trim();
      const note =
        synthesis === ""
          ? `Judge selected ${winner.label} for "${task.planned.id}": ${block.reasons}`
          : `Judge selected ${winner.label} for "${task.planned.id}": ${block.reasons}\n\nSynthesis:\n${synthesis}`;
      this.deps.persistence.postMessage(
        run.id,
        { role: "judge", label: opened.thread.title, threadId: opened.thread.id },
        "all",
        note,
      );

      if (mode === "best_of_n") {
        this.scoreAttempts(run, task.id, winner.threadId);
        await this.cleanupLosingCandidates(project.path, tracker.candidates, winner.threadId);
        this.deps.persistence.updateTask(run.id, task.id, (current) => ({
          ...current,
          activeThreadId: winner.threadId,
          branch: winner.branch,
          assignee: winner.assignee,
          result: winner.result,
          status: "awaiting_review",
        }));
        return;
      }

      await this.runDebateImplementer(run, project, task, winner.assignee, synthesis, signal);
    } catch (error) {
      if (!signal.aborted) {
        const reason = `Judge failed: ${describeError(error)}`;
        if (tracker !== undefined && this.deps.variants.get(task.id) === tracker) {
          await this.abortCandidates(run.id, project.path, task.id, tracker, reason);
        } else {
          this.deps.pool.escalateTask(run.id, task.id, reason);
        }
      }
    } finally {
      releaseJudgeSlot();
      if (judgeThreadId !== null) await this.deps.pool.closeThread(judgeThreadId);
      await finishHandoff();
    }
  }

  /** The judge saw only labels, so its choice is a blind comparison of the attempts' lessons. */
  private scoreAttempts(run: TeamRun, taskId: string, winnerThreadId: string): void {
    const latest = this.deps.persistence.listTasks(run.id).find((entry) => entry.id === taskId);
    if (latest === undefined) return;
    for (const line of this.deps.lessons?.attemptsJudged(run, latest, winnerThreadId) ?? []) {
      this.deps.persistence.postSystem(run.id, line);
    }
  }

  private async runDebateImplementer(
    run: TeamRun,
    project: Project,
    task: TeamTask,
    preferred: ModelRef,
    synthesis: string,
    signal: AbortSignal,
  ): Promise<void> {
    const routing = buildRoutingContext(
      this.deps.providers.listEntries(),
      this.deps.getGlobalActiveSessions(),
      run.options.usageCutoffPercent,
    );
    const assignee =
      profileHeadroom(preferred.profileId, routing, preferred.model) === "available"
        ? preferred
        : pickAssignee(workerPreferences(run.options.routing, task.planned), routing);

    if (assignee === null) {
      this.deps.pool.escalateTask(
        run.id,
        task.id,
        `Debate implementer cannot start: no provider with available headroom for ${task.planned.difficulty} tasks`,
      );
      return;
    }

    this.deps.persistence.updateTask(run.id, task.id, (current) => ({
      ...current,
      status: "running",
      assignee,
    }));
    this.deps.pool.increment("workers", assignee.profileId);
    try {
      await this.deps.runImplementer(run, project, task, assignee, {
        dirSuffix: `impl-a${task.attempts}`,
        branchTag: "-impl",
        title: `Implementer: ${task.planned.title}`,
        brief: `${task.planned.brief}\n\n## Synthesized Approach (from team debate)\n${synthesis}`,
        failPrefix: "Debate implementer",
        signal,
      });
    } finally {
      this.deps.pool.decrement("workers", assignee.profileId);
    }
  }

  private async cleanupLosingCandidates(
    projectPath: string,
    candidates: readonly CandidateRecord[],
    winnerThreadId: string,
  ): Promise<void> {
    const losers = candidates.filter((c) => c.threadId !== winnerThreadId);
    await Promise.all(
      losers.map(async (loser) => {
        await this.deps.pool.closeThread(loser.threadId);
        if (loser.worktreePath !== null) {
          await this.deps.pool.removeWorktreeSafely(projectPath, loser.worktreePath);
        }
      }),
    );
  }

  private async abortCandidates(
    runId: string,
    projectPath: string,
    taskId: string,
    tracker: VariantTracker,
    reason: string,
  ): Promise<void> {
    this.deps.variants.delete(taskId);
    await Promise.all(
      tracker.candidates.map(async (candidate) => {
        await this.deps.pool.closeThread(candidate.threadId);
        if (candidate.worktreePath !== null) {
          await this.deps.pool.removeWorktreeSafely(projectPath, candidate.worktreePath);
        }
      }),
    );
    this.deps.pool.escalateTask(runId, taskId, reason);
  }
}

export function validateJudgeBlock(
  block: JudgeBlock,
  validLabels: ReadonlySet<string>,
  mode: "best_of_n" | "debate",
): { ok: true } | { ok: false; reason: string } {
  if (!validLabels.has(block.winner)) {
    return {
      ok: false,
      reason: `winner "${block.winner}" is not one of the valid labels: ${[...validLabels].join(", ")}`,
    };
  }
  if (mode === "debate" && block.synthesis.trim() === "") {
    return { ok: false, reason: 'debate judge must provide a non-empty "synthesis"' };
  }
  return { ok: true };
}

type StartWorkerAction = Extract<TeamAction, { type: "start_worker" }>;

export function resolveSoloAssignee(
  run: TeamRun,
  task: TeamTask,
  scheduled: ModelRef,
  ctx: RoutingContext,
):
  { kind: "ready"; assignee: ModelRef } | { kind: "defer" } | { kind: "escalate"; reason: string } {
  const prefs = workerPreferences(run.options.routing, task.planned, task.assignee);
  if (
    task.assignee !== null &&
    profileHeadroom(task.assignee.profileId, ctx, task.assignee.model) === "available"
  ) {
    return { kind: "ready", assignee: task.assignee };
  }
  if (profileHeadroom(scheduled.profileId, ctx, scheduled.model) === "available") {
    return { kind: "ready", assignee: scheduled };
  }
  const alternate = pickAssignee(prefs, ctx);
  if (alternate !== null) return { kind: "ready", assignee: alternate };

  if (prefs.some((ref) => profileHeadroom(ref.profileId, ctx, ref.model) === "busy")) {
    return { kind: "defer" };
  }
  return {
    kind: "escalate",
    reason: `No provider with available quota for ${task.planned.difficulty} tasks`,
  };
}

export function resolveVariantActions(
  run: TeamRun,
  task: TeamTask,
  actions: readonly StartWorkerAction[],
  initialCtx: RoutingContext,
):
  | { kind: "ready"; actions: StartWorkerAction[] }
  | { kind: "defer" }
  | { kind: "escalate"; reason: string } {
  let ctx = initialCtx;
  const prefs = workerPreferences(run.options.routing, task.planned, task.assignee);
  const usedProfiles: string[] = [];
  const resolved: StartWorkerAction[] = [];

  for (const action of actions) {
    const chosen =
      profileHeadroom(action.assignee.profileId, ctx, action.assignee.model) === "available"
        ? action.assignee
        : pickAssignee(prefs, ctx, usedProfiles);
    if (chosen === null) {
      if (prefs.some((ref) => profileHeadroom(ref.profileId, ctx, ref.model) === "busy")) {
        return { kind: "defer" };
      }
      return {
        kind: "escalate",
        reason: `No provider with available headroom for ${task.planned.difficulty} variant task`,
      };
    }
    resolved.push({ ...action, assignee: chosen });
    usedProfiles.push(chosen.profileId);
    ctx = withSessionReserved(ctx, chosen.profileId);
  }

  return { kind: "ready", actions: resolved };
}
