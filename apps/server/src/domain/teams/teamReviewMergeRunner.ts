import {
  buildFixPrompt,
  buildReviewerPrompt,
  mergeIssues,
  TaskResultSchema,
  VerdictBlockSchema,
  type Project,
  type ReviewIssue,
  type ReviewVerdict,
  type TeamAction,
  type TeamRun,
  type TeamTask,
} from "@chorus/core";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import type { Store } from "@/domain/persistence/store.js";
import type { ThreadServicePort } from "@/domain/threads/threadPorts.js";

import type { TeamBridge } from "./teamBridge.js";
import type { TeamIntegration } from "./teamIntegration.js";
import type { TeamPersistence } from "./teamPersistence.js";
import { runStructuredTurn } from "./teamPrompts.js";
import { commitIfDirty, describeError, type TeamSessionPool } from "./teamSessionPool.js";

export interface TeamReviewMergeRunnerDeps {
  store: Store;
  persistence: TeamPersistence;
  threads: ThreadServicePort;
  git: WorkspaceGit;
  bridge: TeamBridge;
  integration: TeamIntegration;
  pool: TeamSessionPool;
}

type StartReviewsAction = Extract<TeamAction, { type: "start_reviews" }>;

/** Executes review rounds, worker fix turns (`send_back`), and task branch merges. */
export class TeamReviewMergeRunner {
  constructor(private readonly deps: TeamReviewMergeRunnerDeps) {}

  dispatchReviews(
    run: TeamRun,
    project: Project,
    task: TeamTask,
    action: StartReviewsAction,
    signal: AbortSignal,
    onSettled: () => void,
  ): void {
    this.deps.persistence.updateTask(run.id, task.id, (current) => ({
      ...current,
      status: "in_review",
      reviewRound: action.round,
      escalation: null,
    }));
    for (const reviewer of action.reviewers) {
      this.deps.pool.increment("reviewers", reviewer.ref.profileId);
    }
    this.deps.pool.track(
      this.runReviewRound(run, project, task, action, signal).finally(onSettled),
    );
  }

  dispatchSendBack(
    run: TeamRun,
    task: TeamTask,
    issues: ReviewIssue[],
    signal: AbortSignal,
    onSettled: () => void,
  ): void {
    const threadId = task.activeThreadId;
    const assignee = task.assignee;
    if (threadId === null || assignee === null) {
      this.deps.pool.escalateTask(
        run.id,
        task.id,
        "Cannot send review feedback back: missing worker thread",
      );
      onSettled();
      return;
    }

    this.deps.persistence.updateTask(run.id, task.id, (current) => ({
      ...current,
      status: "running",
      escalation: null,
    }));
    this.deps.pool.increment("workers", assignee.profileId);

    this.deps.pool.track(
      this.runSendBack(run, task, threadId, issues, signal).finally(() => {
        this.deps.pool.decrement("workers", assignee.profileId);
        onSettled();
      }),
    );
  }

  dispatchMerge(
    run: TeamRun,
    project: Project,
    task: TeamTask,
    signal: AbortSignal,
    onSettled: () => void,
  ): void {
    this.deps.pool.active.merging = true;
    this.deps.persistence.updateTask(run.id, task.id, (current) => ({
      ...current,
      status: "merging",
      escalation: null,
    }));

    this.deps.pool.track(
      this.runMerge(run, project, task, signal).finally(() => {
        this.deps.pool.active.merging = false;
        onSettled();
      }),
    );
  }

  private async runReviewRound(
    run: TeamRun,
    project: Project,
    task: TeamTask,
    action: StartReviewsAction,
    signal: AbortSignal,
  ): Promise<void> {
    const workerThread =
      task.activeThreadId === null ? null : this.deps.store.getThread(task.activeThreadId);
    const baseRef = workerThread?.worktree?.baseRef ?? run.baseRef ?? "HEAD";
    const previousIssues =
      action.round > 1
        ? mergeIssues(task.verdicts.filter((verdict) => verdict.round === action.round - 1))
        : [];
    const result = task.result;
    if (result === null) {
      for (const reviewer of action.reviewers) {
        this.deps.pool.decrement("reviewers", reviewer.ref.profileId);
      }
      this.deps.pool.escalateTask(run.id, task.id, "Cannot review task without a worker result");
      return;
    }

    const errors: string[] = [];
    await Promise.all(
      action.reviewers.map(async (reviewer) => {
        const thread = this.deps.threads.createTeamThread({
          projectId: project.id,
          profileId: reviewer.ref.profileId,
          model: { model: reviewer.ref.model, effort: reviewer.ref.effort },
          mode: "plan",
          title: `Reviewer R${action.round}: ${task.planned.title}`,
          worktree: workerThread?.worktree ?? null,
          team: { runId: run.id, taskId: task.id, role: "reviewer" },
        });
        const mcp = this.deps.pool.mcpForThread({
          runId: run.id,
          taskId: task.id,
          threadId: thread.id,
          role: "reviewer",
          label: thread.title,
        });

        try {
          const outcome = await runStructuredTurn({
            threads: this.deps.threads,
            threadId: thread.id,
            prompt: buildReviewerPrompt({
              task: task.planned,
              result,
              baseRef,
              round: action.round,
              previousIssues,
              checkOutput: null,
            }),
            tag: "chorus-verdict",
            schema: VerdictBlockSchema,
            mcpServers: mcp.mcpServers,
            signal,
          });
          if (!outcome.ok) {
            if (!signal.aborted && !outcome.interrupted) {
              errors.push(`${reviewer.ref.profileId}: ${outcome.reason}`);
            }
            return;
          }
          const verdict: ReviewVerdict = {
            id: this.deps.persistence.idGenerator(),
            taskId: task.id,
            round: action.round,
            reviewer: reviewer.ref,
            threadId: thread.id,
            independent: reviewer.independent,
            at: this.deps.persistence.clock(),
            ...outcome.value,
          };
          this.deps.persistence.updateTask(run.id, task.id, (current) => ({
            ...current,
            verdicts: [...current.verdicts, verdict],
          }));
        } catch (error) {
          errors.push(`${reviewer.ref.profileId}: ${describeError(error)}`);
        } finally {
          this.deps.pool.decrement("reviewers", reviewer.ref.profileId);
          await this.deps.pool.closeThread(thread.id);
        }
      }),
    );

    if (signal.aborted) return;
    const latest = this.deps.persistence.listTasks(run.id).find((entry) => entry.id === task.id);
    const roundVerdicts = latest?.verdicts.filter((v) => v.round === action.round) ?? [];
    if (roundVerdicts.length === 0) {
      this.deps.pool.escalateTask(
        run.id,
        task.id,
        `Review round ${action.round} failed: ${errors.join("; ") || "no verdicts"}`,
      );
      return;
    }

    this.deps.persistence.updateTask(run.id, task.id, (current) => ({
      ...current,
      status: "reviewed",
    }));
  }

  private async runSendBack(
    run: TeamRun,
    task: TeamTask,
    threadId: string,
    issues: ReviewIssue[],
    signal: AbortSignal,
  ): Promise<void> {
    try {
      const workerThread = this.deps.store.getThread(threadId);
      const mcp = this.deps.pool.mcpForThread({
        runId: run.id,
        taskId: task.id,
        threadId,
        role: "worker",
        label: workerThread?.title ?? `Worker: ${task.planned.title}`,
      });
      this.deps.bridge.clearSubmittedResult(mcp.token);

      const outcome = await runStructuredTurn({
        threads: this.deps.threads,
        threadId,
        prompt: buildFixPrompt({
          issues,
          round: task.reviewRound,
          maxRounds: run.options.maxReviewRounds,
        }),
        tag: "chorus-result",
        schema: TaskResultSchema,
        mcpServers: mcp.mcpServers,
        signal,
        acceptBridgeResult: () => this.deps.bridge.getSubmittedResult(mcp.token),
      });
      if (!outcome.ok) {
        if (!signal.aborted && !outcome.interrupted) {
          this.deps.pool.escalateTask(run.id, task.id, `Worker fix failed: ${outcome.reason}`);
        }
        return;
      }

      if (workerThread?.worktree !== null && workerThread?.worktree !== undefined) {
        await commitIfDirty(
          this.deps.git,
          workerThread.worktree.path,
          `team(${run.id}): ${task.planned.id} review round ${task.reviewRound} fixes`,
        );
      }
      this.deps.persistence.updateTask(run.id, task.id, (current) => ({
        ...current,
        result: outcome.value,
        status: "awaiting_review",
      }));
    } catch (error) {
      if (!signal.aborted) {
        this.deps.pool.escalateTask(run.id, task.id, `Worker fix failed: ${describeError(error)}`);
      }
    }
  }

  private async runMerge(
    run: TeamRun,
    project: Project,
    task: TeamTask,
    signal: AbortSignal,
  ): Promise<void> {
    try {
      const merged = await this.deps.integration.mergeTaskBranch(run, project, task, signal);
      if (signal.aborted) return;
      if (merged.ok) {
        await Promise.all(
          task.workerThreadIds.map((threadId) => this.deps.pool.closeThread(threadId)),
        );
        this.deps.persistence.updateTask(run.id, task.id, (current) => ({
          ...current,
          status: "merged",
          escalation: null,
        }));
        return;
      }
      this.deps.pool.escalateTask(run.id, task.id, merged.reason);
    } catch (error) {
      if (!signal.aborted) {
        this.deps.pool.escalateTask(run.id, task.id, `Merge failed: ${describeError(error)}`);
      }
    }
  }
}
