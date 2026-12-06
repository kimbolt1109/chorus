import {
  buildJudgePrompt,
  buildWorkerPrompt,
  clampPermissionMode,
  JudgeBlockSchema,
  pickAssignee,
  profileHeadroom,
  TaskResultSchema,
  type JudgeBlock,
  type ModelRef,
  type Project,
  type TaskResult,
  type TeamAction,
  type TeamRun,
  type TeamTask,
} from "@chorus/core";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import type { ProviderRegistryPort } from "@/domain/providers/providerPorts.js";
import type { ThreadServicePort } from "@/domain/threads/threadPorts.js";

import type { TeamBridge } from "./teamBridge.js";
import { buildRoutingContext, type TeamPersistence } from "./teamPersistence.js";
import { formatDiffStat, runStructuredTurn, validateJudgeBlock } from "./teamPrompts.js";
import { commitIfDirty, describeError, type TeamSessionPool } from "./teamSessionPool.js";

export interface TeamWorkerRunnerDeps {
  persistence: TeamPersistence;
  threads: ThreadServicePort;
  providers: ProviderRegistryPort;
  git: WorkspaceGit;
  bridge: TeamBridge;
  pool: TeamSessionPool;
  getGlobalActiveSessions: () => Record<string, number>;
}

type StartWorkerAction = Extract<TeamAction, { type: "start_worker" }>;

interface CandidateRecord {
  label: string;
  index: number;
  threadId: string;
  branch: string | null;
  assignee: ModelRef;
  result: TaskResult;
  diffStat: string;
}

interface VariantTracker {
  mode: "attempt" | "proposal";
  expectedCount: number;
  settledCount: number;
  candidates: CandidateRecord[];
  errors: string[];
}

/** Runs solo workers, multi-worker variants (best_of_n/debate), judges, and debate implementers. */
export class TeamWorkerRunner {
  private readonly variants = new Map<string, VariantTracker>();

  constructor(private readonly deps: TeamWorkerRunnerDeps) {}

  dispatchWorkerGroup(
    run: TeamRun,
    project: Project,
    task: TeamTask,
    actions: StartWorkerAction[],
    signal: AbortSignal,
    onSettled: () => void,
  ): void {
    const first = actions[0];
    if (first === undefined) return;
    const isSolo = first.variant === null;
    const nextAttempts = task.attempts + 1;
    const soloAssignee = isSolo ? this.pickAvailable(run, task.assignee, first.assignee) : null;

    this.deps.persistence.updateTask(run.id, task.id, (current) => ({
      ...current,
      status: "running",
      attempts: nextAttempts,
      assignee: soloAssignee ?? current.assignee,
      activeThreadId: null,
      branch: null,
      result: null,
      verdicts: [],
      reviewRound: 0,
      escalation: null,
    }));

    if (isSolo && soloAssignee !== null) {
      this.deps.pool.increment("workers", soloAssignee.profileId);
      this.deps.pool.track(
        this.runImplementer(run, project, task, soloAssignee, {
          dirSuffix: `a${nextAttempts}`,
          branchTag: "",
          title: `Worker: ${task.planned.title}`,
          brief: task.planned.brief,
          failPrefix: "Worker",
          signal,
        }).finally(() => {
          this.deps.pool.decrement("workers", soloAssignee.profileId);
          onSettled();
        }),
      );
      return;
    }

    const tracker: VariantTracker = {
      mode: first.variant?.mode ?? "attempt",
      expectedCount: first.variant?.of ?? actions.length,
      settledCount: 0,
      candidates: [],
      errors: [],
    };
    this.variants.set(task.id, tracker);
    for (const action of actions) {
      this.deps.pool.increment("workers", action.assignee.profileId);
      this.deps.pool.track(
        this.runVariantWorker(run, project, task, action, nextAttempts, tracker, signal).finally(
          () => {
            this.deps.pool.decrement("workers", action.assignee.profileId);
            this.finishVariant(run.id, task.id, tracker, signal);
            onSettled();
          },
        ),
      );
    }
  }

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

  private async runImplementer(
    run: TeamRun,
    project: Project,
    task: TeamTask,
    assignee: ModelRef,
    opts: {
      dirSuffix: string;
      branchTag: string;
      title: string;
      brief: string;
      failPrefix: string;
      signal: AbortSignal;
    },
  ): Promise<void> {
    try {
      const worktree = await this.deps.pool.createWorkerWorktree(
        run,
        project,
        task,
        opts.dirSuffix,
        opts.branchTag,
      );
      const opened = this.deps.pool.openAgentThread({
        runId: run.id,
        projectId: project.id,
        taskId: task.id,
        role: "worker",
        title: opts.title,
        modelRef: assignee,
        mode: clampPermissionMode("full", project.defaultMode),
        worktree,
      });
      this.deps.persistence.updateTask(run.id, task.id, (current) => ({
        ...current,
        workerThreadIds: [...current.workerThreadIds, opened.thread.id],
        activeThreadId: opened.thread.id,
        branch: worktree.branch,
        assignee,
      }));
      const outcome = await this.runResultTurn(
        run,
        project,
        task,
        opened,
        opts.brief,
        null,
        opts.signal,
      );
      if (!outcome.ok) {
        if (!opts.signal.aborted && !outcome.interrupted) {
          this.deps.pool.escalateTask(
            run.id,
            task.id,
            `${opts.failPrefix} failed: ${outcome.reason}`,
          );
        }
        return;
      }
      await commitIfDirty(this.deps.git, worktree.path, `team(${run.id}): ${task.planned.id}`);
      this.deps.persistence.updateTask(run.id, task.id, (current) => ({
        ...current,
        result: outcome.value,
        status: "awaiting_review",
        escalation: null,
      }));
    } catch (error) {
      if (!opts.signal.aborted) {
        this.deps.pool.escalateTask(
          run.id,
          task.id,
          `${opts.failPrefix} failed: ${describeError(error)}`,
        );
      }
    }
  }

  private async runVariantWorker(
    run: TeamRun,
    project: Project,
    task: TeamTask,
    action: StartWorkerAction,
    attempt: number,
    tracker: VariantTracker,
    signal: AbortSignal,
  ): Promise<void> {
    const variant = action.variant;
    if (variant === null) return;
    const isProposal = variant.mode === "proposal";
    const label = String.fromCharCode(65 + variant.index);
    let threadId: string | null = null;
    try {
      const worktree = isProposal
        ? null
        : await this.deps.pool.createWorkerWorktree(
            run,
            project,
            task,
            `v${variant.index + 1}-a${attempt}`,
            `-v${variant.index + 1}`,
          );
      const opened = this.deps.pool.openAgentThread({
        runId: run.id,
        projectId: project.id,
        taskId: task.id,
        role: "worker",
        title: `${isProposal ? "Proposal" : "Attempt"} ${label}: ${task.planned.title}`,
        modelRef: action.assignee,
        mode: isProposal ? "plan" : clampPermissionMode("full", project.defaultMode),
        worktree,
      });
      threadId = opened.thread.id;
      this.deps.persistence.updateTask(run.id, task.id, (current) => ({
        ...current,
        workerThreadIds: [...current.workerThreadIds, opened.thread.id],
      }));
      const outcome = await this.runResultTurn(
        run,
        project,
        task,
        opened,
        task.planned.brief,
        variant,
        signal,
      );
      if (!outcome.ok) {
        if (!signal.aborted && !outcome.interrupted)
          tracker.errors.push(`${label}: ${outcome.reason}`);
        await this.deps.pool.closeThread(opened.thread.id);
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
        await this.deps.pool.closeThread(opened.thread.id);
      }
      tracker.candidates.push({
        label,
        index: variant.index,
        threadId: opened.thread.id,
        branch: worktree?.branch ?? null,
        assignee: action.assignee,
        result: outcome.value,
        diffStat,
      });
    } catch (error) {
      tracker.errors.push(`${label}: ${describeError(error)}`);
      if (threadId !== null) await this.deps.pool.closeThread(threadId);
    }
  }

  private finishVariant(
    runId: string,
    taskId: string,
    tracker: VariantTracker,
    signal: AbortSignal,
  ): void {
    tracker.settledCount += 1;
    if (tracker.settledCount < tracker.expectedCount || signal.aborted) return;
    tracker.candidates.sort((a, b) => a.index - b.index);
    if (tracker.candidates.length === 0) {
      this.variants.delete(taskId);
      this.deps.pool.escalateTask(
        runId,
        taskId,
        `All ${tracker.mode} workers failed: ${tracker.errors.join("; ")}`,
      );
      return;
    }
    if (tracker.mode === "attempt" && tracker.candidates.length === 1) {
      const sole = tracker.candidates[0]!;
      this.variants.delete(taskId);
      this.deps.persistence.postSystem(
        runId,
        `Only attempt ${sole.label} completed for task "${taskId}"; sending it directly to review.`,
      );
      this.deps.persistence.updateTask(runId, taskId, (current) => ({
        ...current,
        activeThreadId: sole.threadId,
        branch: sole.branch,
        assignee: sole.assignee,
        result: sole.result,
        status: "awaiting_review",
      }));
      return;
    }
    this.deps.persistence.updateTask(runId, taskId, (current) => ({
      ...current,
      status: "awaiting_judge",
    }));
  }

  private async runJudgeFlow(
    run: TeamRun,
    project: Project,
    task: TeamTask,
    judge: ModelRef,
    signal: AbortSignal,
  ): Promise<void> {
    const tracker = this.variants.get(task.id);
    if (tracker === undefined || tracker.candidates.length === 0) {
      this.deps.pool.decrement("judges", judge.profileId);
      this.deps.pool.escalateTask(run.id, task.id, "No candidates available for judge evaluation");
      return;
    }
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

    const block = await this.evaluateJudge(
      run,
      task,
      tracker,
      mode,
      opened,
      judge.profileId,
      signal,
    );
    if (block === null || signal.aborted) return;

    this.variants.delete(task.id);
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
      await Promise.all(
        tracker.candidates
          .filter((c) => c.threadId !== winner.threadId)
          .map((c) => this.deps.pool.closeThread(c.threadId)),
      );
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

    const fallback = pickAssignee(
      run.options.routing[task.planned.difficulty],
      this.routingCtx(run),
    );
    const assignee = this.pickAvailable(run, winner.assignee, fallback ?? winner.assignee);
    this.deps.persistence.updateTask(run.id, task.id, (current) => ({
      ...current,
      status: "running",
      assignee,
    }));
    this.deps.pool.increment("workers", assignee.profileId);
    try {
      await this.runImplementer(run, project, task, assignee, {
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

  private async evaluateJudge(
    run: TeamRun,
    task: TeamTask,
    tracker: VariantTracker,
    mode: "best_of_n" | "debate",
    opened: ReturnType<TeamSessionPool["openAgentThread"]>,
    judgeProfileId: string,
    signal: AbortSignal,
  ): Promise<JudgeBlock | null> {
    try {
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
      if (!outcome.ok) {
        if (!signal.aborted && !outcome.interrupted) {
          await this.abortCandidates(run.id, task.id, tracker, `Judge failed: ${outcome.reason}`);
        }
        return null;
      }
      return outcome.value;
    } catch (error) {
      if (!signal.aborted) {
        await this.abortCandidates(
          run.id,
          task.id,
          tracker,
          `Judge failed: ${describeError(error)}`,
        );
      }
      return null;
    } finally {
      this.deps.pool.decrement("judges", judgeProfileId);
      await this.deps.pool.closeThread(opened.thread.id);
    }
  }

  private runResultTurn(
    run: TeamRun,
    project: Project,
    task: TeamTask,
    opened: ReturnType<TeamSessionPool["openAgentThread"]>,
    brief: string,
    variant: StartWorkerAction["variant"],
    signal: AbortSignal,
  ) {
    return runStructuredTurn({
      threads: this.deps.threads,
      threadId: opened.thread.id,
      prompt: buildWorkerPrompt({
        task: { ...task.planned, brief },
        goal: run.goal,
        planSummary: run.plan?.summary ?? run.goal,
        dependencies: this.deps.pool.dependencySummaries(run.id, task.planned.dependsOn),
        checkCommand: run.options.checkCommand ?? project.checkCommand,
        variant,
      }),
      tag: "chorus-result",
      schema: TaskResultSchema,
      mcpServers: opened.mcpServers,
      signal,
      acceptBridgeResult: () => this.deps.bridge.getSubmittedResult(opened.token),
    });
  }

  private async abortCandidates(
    runId: string,
    taskId: string,
    tracker: VariantTracker,
    reason: string,
  ) {
    this.variants.delete(taskId);
    await Promise.all(tracker.candidates.map((c) => this.deps.pool.closeThread(c.threadId)));
    this.deps.pool.escalateTask(runId, taskId, reason);
  }

  private pickAvailable(run: TeamRun, preferred: ModelRef | null, fallback: ModelRef): ModelRef {
    if (preferred === null) return fallback;
    return profileHeadroom(preferred.profileId, this.routingCtx(run)) === "available"
      ? preferred
      : fallback;
  }

  private routingCtx(run: TeamRun) {
    return buildRoutingContext(
      this.deps.providers.listEntries(),
      this.deps.getGlobalActiveSessions(),
      run.options.usageCutoffPercent,
    );
  }
}
