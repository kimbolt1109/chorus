import {
  buildFixPrompt,
  TaskResultSchema,
  type Project,
  type ReviewIssue,
  type TeamRun,
  type TeamTask,
} from "@chorus/core";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import type { Store } from "@/domain/persistence/store.js";
import type { ThreadServicePort } from "@/domain/threads/threadPorts.js";
import { getLogger, type Logger } from "@/lib/logger.js";

import { noteBranchAuthor } from "./branchAuthorship.js";
import { assertSafeToOpen, FolderRefusedError } from "./folderGuard.js";
import type { FolderSettings } from "./folderSettings.js";
import { putDownForQuota } from "./quotaStops.js";
import type { TeamBridge } from "./teamBridge.js";
import type { TeamChecks } from "./teamChecks.js";
import {
  completeWithChanges,
  NOOP_HANDOFF_RECORDER,
  workerHandoff,
  type ChangeScope,
} from "./teamHandoffs.js";
import type { MergedTask, TeamIntegration } from "./teamIntegration.js";
import type { TeamPersistence } from "./teamPersistence.js";
import type { HandoffRecorderPort } from "./teamPorts.js";
import { commitIfDirty, describeError, type TeamSessionPool } from "./teamSessionPool.js";
import { isOutOfQuota, runStructuredTurn } from "./teamStructuredTurn.js";

export interface TeamReviewMergeRunnerDeps {
  store: Store;
  persistence: TeamPersistence;
  threads: ThreadServicePort;
  git: WorkspaceGit;
  folderSettings: Pick<FolderSettings, "changed">;
  bridge: TeamBridge;
  integration: TeamIntegration;
  pool: TeamSessionPool;
  logger?: Logger;
  /** Records each fix turn as a GrokBot handoff; omitted means nothing is recorded. */
  handoffs?: HandoffRecorderPort;
  /** Uriel's own runs of the check command. */
  checks: TeamChecks;
}

/** Executes worker fix turns (`send_back`) and task branch merges. */
export class TeamReviewMergeRunner {
  private readonly logger: Logger;
  private readonly handoffs: HandoffRecorderPort;

  constructor(private readonly deps: TeamReviewMergeRunnerDeps) {
    this.logger = deps.logger ?? getLogger("teams.reviewMerge");
    this.handoffs = deps.handoffs ?? NOOP_HANDOFF_RECORDER;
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
      this.deps.pool.escalateInPass(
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
      attempts: current.attempts + 1,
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
    this.deps.persistence.updateTask(run.id, task.id, (current) => ({
      ...current,
      status: "merging",
      escalation: null,
      mergeGap: undefined,
    }));
    this.deps.pool.active.merging = true;

    this.deps.pool.track(
      this.runMerge(run, project, task, signal, onSettled).finally(() => {
        this.deps.pool.active.merging = false;
        onSettled();
      }),
    );
  }

  /** The merge takes the reviewed commit; this says so when the branch has moved past it. */
  private async noteLateCommits(run: TeamRun, task: TeamTask): Promise<void> {
    const threadId = task.activeThreadId;
    const thread = threadId === null ? null : this.deps.store.getThread(threadId);
    const path = thread?.worktree?.path ?? task.pipeline?.worktreePath ?? null;
    if (task.reviewedCommit === undefined || path === null) return;
    const head = await this.deps.git.headCommit(path).catch((error: unknown) => {
      this.logger.warn("could not read the tip of the task branch", { path, error });
      return null;
    });
    if (head === null || head === task.reviewedCommit) return;
    this.deps.persistence.postSystem(
      run.id,
      `Task "${task.planned.id}": commits made after the review were not merged. They are still on branch ${task.branch ?? "of the task"}.`,
    );
  }

  private async runSendBack(
    run: TeamRun,
    task: TeamTask,
    threadId: string,
    issues: ReviewIssue[],
    signal: AbortSignal,
  ): Promise<void> {
    const handoff = this.handoffs.open(
      workerHandoff(
        task,
        task.assignee,
        `Fix review round ${task.reviewRound}: ${task.planned.title}`,
      ),
    );
    let scope: ChangeScope | null = null;
    try {
      const workerThread = this.deps.store.getThread(threadId);
      if (workerThread?.worktree != null) {
        scope = { cwd: workerThread.worktree.path, ref: workerThread.worktree.baseRef };
      }
      const mcp = this.deps.pool.mcpForThread({
        runId: run.id,
        taskId: task.id,
        threadId,
        role: "worker",
        label: workerThread?.title ?? `Worker: ${task.planned.title}`,
      });
      this.deps.bridge.clearSubmittedResult(mcp.token);

      const authored =
        workerThread?.worktree == null
          ? null
          : await noteBranchAuthor(this.deps, {
              runId: run.id,
              taskId: task.id,
              profileId: workerThread.profileId,
              cwd: workerThread.worktree.path,
              freshBranch: false,
              measure: "files",
              signal,
            });
      await assertSafeToOpen(
        this.deps.folderSettings,
        run.id,
        workerThread?.worktree ?? null,
        workerThread !== null && this.deps.pool.readsProjectEnvFile(workerThread.profileId),
        "the work was not sent back to its worker",
      );
      const outcome = await runStructuredTurn({
        threads: this.deps.threads,
        threadId,
        prompt: buildFixPrompt({
          goal: run.goal,
          task: task.planned,
          issues,
          round: task.reviewRound,
          maxRounds: run.options.maxReviewRounds,
        }),
        tag: "chorus-result",
        schema: TaskResultSchema,
        mcpServers: mcp.mcpServers,
        signal,
        ...(task.assignee === null
          ? {}
          : { seat: this.deps.pool.seats.of("workers", task.assignee.profileId) }),
        acceptBridgeResult: () => this.deps.bridge.getSubmittedResult(mcp.token),
        clearBridgeResult: () => this.deps.bridge.clearSubmittedResult(mcp.token),
      });
      await authored?.();
      if (isOutOfQuota(outcome) && workerThread !== null && !signal.aborted) {
        // Still reviewed, so the same issues are sent to whoever goes on with the fix.
        const cutOff = { run, task, thread: workerThread, reason: outcome.reason };
        await putDownForQuota(this.deps, cutOff, { status: "reviewed" });
        return;
      }
      if (!outcome.ok) {
        if (!signal.aborted) {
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
      if (signal.aborted) return;
      this.deps.pool.endPhase(run.id, task.id, (current) => ({
        ...current,
        result: outcome.value,
        status: "awaiting_review",
      }));
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof FolderRefusedError) {
        this.deps.pool.refuseFolder(run.id, task, error.message);
      } else {
        this.deps.pool.escalateTask(run.id, task.id, `Worker fix failed: ${describeError(error)}`);
      }
    } finally {
      if (!signal.aborted) await this.deps.pool.restThread(threadId);
      await completeWithChanges(handoff, this.deps.git, scope);
    }
  }

  /**
   * The task counts as merged as soon as its commit is in, so what depends on it starts while the
   * check of the merge still runs.
   */
  private async runMerge(
    run: TeamRun,
    project: Project,
    task: TeamTask,
    signal: AbortSignal,
    onMerged: () => void,
  ): Promise<void> {
    let isIn = false;
    const settle = async ({ held }: MergedTask): Promise<void> => {
      await Promise.all(
        task.workerThreadIds.map((threadId) => this.deps.pool.closeThread(threadId)),
      );
      await this.deps.pool.cleanupTaskWorktrees(project.path, task.workerThreadIds);
      this.deps.pool.endPhase(run.id, task.id, (current) => ({
        ...current,
        status: "merged",
        // A merge that weakened tests stays marked on the task until the owner approves the run.
        escalation: held ?? null,
      }));
      isIn = true;
      onMerged();
    };
    try {
      await this.noteLateCommits(run, task);
      const { checks, integration } = this.deps;
      const merged = await integration.mergeAndCheck(run, project, task, checks, signal, settle);
      if (merged.ok || signal.aborted) return;
      if (merged.isUnresolved) {
        this.deps.pool.escalateTask(run.id, task.id, merged.reason, { unmergeable: true });
      } else {
        this.leaveUnmerged(run, task, merged.reason);
      }
    } catch (error) {
      if (isIn) {
        this.logger.warn("a step after a merge failed", { runId: run.id, taskId: task.id, error });
      } else if (!signal.aborted) {
        this.leaveUnmerged(run, task, `Merge failed: ${describeError(error)}`);
      }
    }
  }

  /** The merge did not get as far as a conflict that nobody can resolve, so it can be made again. */
  private leaveUnmerged(run: TeamRun, task: TeamTask, reason: string): void {
    const { pool } = this.deps;
    if (task.branch === null) {
      pool.escalateTask(run.id, task.id, reason);
      return;
    }
    const what = `${reason.replace(/\.$/, "")}. The finished work stays on branch ${task.branch}, and a retry only merges it again.`;
    pool.escalateTask(run.id, task.id, what, { mergeGap: true });
  }
}
