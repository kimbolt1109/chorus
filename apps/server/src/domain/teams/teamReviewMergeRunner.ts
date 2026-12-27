import {
  buildFixPrompt,
  buildReviewerPrompt,
  decideReview,
  mergeIssues,
  noChangeVerdict,
  reviewersStillNeeded,
  TaskResultSchema,
  VerdictBlockSchema,
  type BaseCheck,
  type Project,
  type ReviewIssue,
  type ReviewVerdict,
  type TaskCheck,
  type TeamAction,
  type TeamRun,
  type TeamTask,
} from "@chorus/core";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import type { Store } from "@/domain/persistence/store.js";
import type { ThreadServicePort } from "@/domain/threads/threadPorts.js";
import { getLogger, type Logger } from "@/lib/logger.js";

import { changedAgentSettings, settingsChangedReason } from "./agentSettings.js";
import { noteBranchAuthor } from "./branchAuthorship.js";
import type { TeamBridge } from "./teamBridge.js";
import type { TeamChecks } from "./teamChecks.js";
import {
  completeWithChanges,
  NOOP_HANDOFF_RECORDER,
  pathsChangedSince,
  readOnlyHandoff,
  workerHandoff,
  type ChangeScope,
} from "./teamHandoffs.js";
import type { MergedTask, TeamIntegration } from "./teamIntegration.js";
import { NOOP_LESSON_GUIDE, scoreFirstReview } from "./teamLessons.js";
import type { TeamPersistence } from "./teamPersistence.js";
import type { HandoffRecorderPort, LessonGuidePort } from "./teamPorts.js";
import { commitIfDirty, describeError, type TeamSessionPool } from "./teamSessionPool.js";
import { runStructuredTurn } from "./teamStructuredTurn.js";

export interface TeamReviewMergeRunnerDeps {
  store: Store;
  persistence: TeamPersistence;
  threads: ThreadServicePort;
  git: WorkspaceGit;
  bridge: TeamBridge;
  integration: TeamIntegration;
  pool: TeamSessionPool;
  logger?: Logger;
  /** Records each reviewer and fix turn as a GrokBot handoff; omitted means nothing is recorded. */
  handoffs?: HandoffRecorderPort;
  /** Uriel's own runs of the check command. */
  checks: TeamChecks;
  /** Told how each task's first review went. */
  lessons?: LessonGuidePort;
}

type StartReviewsAction = Extract<TeamAction, { type: "start_reviews" }>;

/** Executes review rounds, worker fix turns (`send_back`), and task branch merges. */
export class TeamReviewMergeRunner {
  private readonly logger: Logger;
  private readonly handoffs: HandoffRecorderPort;

  constructor(private readonly deps: TeamReviewMergeRunnerDeps) {
    this.logger = deps.logger ?? getLogger("teams.reviewMerge");
    this.handoffs = deps.handoffs ?? NOOP_HANDOFF_RECORDER;
  }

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
      restarts: undefined,
      escalation: null,
    }));
    const wanted = run.options.reviewersPerTask;
    const answered = task.verdicts.filter(({ round }) => round === action.round).length;
    const reviewers = reviewersStillNeeded(task, action.round, action.reviewers, wanted);
    if (answered + reviewers.length < wanted) {
      this.deps.persistence.postSystem(
        run.id,
        `Task "${task.planned.id}": only ${answered + reviewers.length} of ${wanted} reviewers could be staffed for round ${action.round}.`,
      );
    }
    if (action.sharedAuthorship === true && reviewers.length > 0) {
      const names = reviewers.map((reviewer) => reviewer.ref.profileId).join(", ");
      this.deps.persistence.postSystem(
        run.id,
        `Task "${task.planned.id}": no other provider is left to review round ${action.round}, so ${names} reviews it although its provider wrote part of this branch.`,
      );
    }
    for (const reviewer of reviewers) {
      this.deps.pool.increment("reviewers", reviewer.ref.profileId);
    }
    this.deps.pool.track(
      this.runReviewRound(run, project, task, { ...action, reviewers }, signal).finally(onSettled),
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
    this.deps.pool.active.merging = true;
    this.deps.persistence.updateTask(run.id, task.id, (current) => ({
      ...current,
      status: "merging",
      escalation: null,
    }));

    this.deps.pool.track(
      this.runMerge(run, project, task, signal, onSettled).finally(() => {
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
    const slots = action.reviewers.map((reviewer) => ({
      profileId: reviewer.ref.profileId,
      released: false,
    }));
    const releaseSlot = (index: number): void => {
      const slot = slots[index];
      if (slot === undefined || slot.released) return;
      slot.released = true;
      this.deps.pool.decrement("reviewers", slot.profileId);
    };

    try {
      const workerThread =
        task.activeThreadId === null ? null : this.deps.store.getThread(task.activeThreadId);
      const fallbackWorktree =
        task.pipeline?.worktreePath != null && task.branch !== null
          ? {
              path: task.pipeline.worktreePath,
              branch: task.branch,
              baseRef: task.pipeline.baseRef ?? run.baseRef ?? "HEAD",
            }
          : null;
      const reviewWorktree = workerThread?.worktree ?? fallbackWorktree;
      const baseRef = reviewWorktree?.baseRef ?? run.baseRef ?? "HEAD";
      const previousIssues =
        action.round > 1
          ? mergeIssues(task.verdicts.filter((verdict) => verdict.round === action.round - 1))
          : [];
      const result = task.result;
      if (result === null) {
        this.deps.pool.escalateTask(run.id, task.id, "Cannot review task without a worker result");
        return;
      }

      // Once a round has said nothing changed, a worker's reason for that is for reviewers to judge.
      const unexplained = action.round === 1 || !result.openQuestions.some((q) => q.trim() !== "");
      if (
        task.planned.kind === "implement" &&
        unexplained &&
        reviewWorktree !== null &&
        (await this.deps.git.diffStat(reviewWorktree.path, reviewWorktree.baseRef, "worktree"))
          .files === 0
      ) {
        this.failUnchanged(run, task, action.round);
        return;
      }

      const { check, base, alreadyFailing, leftovers } = await this.runCheck(
        run,
        project,
        task,
        reviewWorktree,
        action.round,
        signal,
      );
      if (signal.aborted) return;
      const reviewers = action.reviewers.map((reviewer) => reviewer.ref.profileId);
      if (
        reviewWorktree !== null &&
        reviewers.length > 0 &&
        !(await this.sealForReview(run, task, reviewWorktree, reviewers))
      ) {
        return;
      }

      const errors: string[] = [];
      await Promise.all(
        action.reviewers.map(async (reviewer, index) => {
          const handoff = this.handoffs.open(
            readOnlyHandoff(
              task,
              reviewer.ref,
              "verifier",
              `Review round ${action.round}: ${task.planned.title}`,
            ),
          );
          let threadId: string | null = null;
          try {
            const thread = this.deps.threads.createTeamThread({
              projectId: project.id,
              profileId: reviewer.ref.profileId,
              model: { model: reviewer.ref.model, effort: reviewer.ref.effort },
              mode: "plan",
              title: `Reviewer R${action.round}: ${task.planned.title}`,
              worktree: reviewWorktree,
              team: { runId: run.id, taskId: task.id, role: "reviewer" },
            });
            threadId = thread.id;
            const mcp = this.deps.pool.mcpForThread({
              runId: run.id,
              taskId: task.id,
              threadId: thread.id,
              role: "reviewer",
              label: thread.title,
            });
            const outcome = await runStructuredTurn({
              threads: this.deps.threads,
              threadId: thread.id,
              prompt: buildReviewerPrompt({
                goal: run.goal,
                task: task.planned,
                result,
                baseRef,
                round: action.round,
                previousIssues,
                checkOutput: check,
                baseCheck: base,
                alreadyFailing,
                passScore: run.options.passScore,
              }),
              tag: "chorus-verdict",
              schema: VerdictBlockSchema,
              mcpServers: mcp.mcpServers,
              signal,
            });
            if (!outcome.ok) {
              if (!signal.aborted) {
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
            if (!signal.aborted) {
              errors.push(`${reviewer.ref.profileId}: ${describeError(error)}`);
            }
          } finally {
            releaseSlot(index);
            if (threadId !== null) await this.deps.pool.closeThread(threadId);
            // The worker committed before review, so apart from what the check left behind, a dirty
            // worktree now is the reviewers' doing.
            await handoff.complete(async () => {
              if (reviewWorktree === null) return [];
              const dirty = await pathsChangedSince(this.deps.git, reviewWorktree.path, "HEAD");
              return dirty.filter((path) => !leftovers.has(path));
            });
          }
        }),
      );

      if (signal.aborted) return;
      const latest = this.deps.persistence.listTasks(run.id).find((entry) => entry.id === task.id);
      const roundVerdicts = latest?.verdicts.filter((v) => v.round === action.round) ?? [];
      // A round resumed after it lost a reviewer already holds some of its verdicts.
      const expected =
        task.verdicts.filter(({ round }) => round === action.round).length +
        action.reviewers.length;
      if (errors.length > 0 || roundVerdicts.length < expected) {
        const detail = errors.join("; ") || "incomplete review panel";
        // A verdict that is missing can only add objections, so a rejection stands without it.
        const decided = decideReview(roundVerdicts, action.round, run.options).outcome;
        if (roundVerdicts.length > 0 && decided !== "passed") {
          const missing = `${expected - roundVerdicts.length} of ${expected}`;
          const next =
            decided === "escalated"
              ? "Another reviewer rejected the work."
              : "Another reviewer rejected the work, so it goes back now.";
          this.logger.warn("a review round is decided without every reviewer", {
            runId: run.id,
            taskId: task.id,
            round: action.round,
            errors,
          });
          this.deps.persistence.postSystem(
            run.id,
            `Task "${task.planned.id}": Review round ${action.round} is missing ${missing} verdicts (${detail}). ${next}`,
          );
          this.closeRound(run, task, action.round);
          return;
        }
        const reason = `Review round ${action.round} incomplete (${roundVerdicts.length}/${expected} verdicts): ${detail}`;
        this.logger.warn("review round failed or lost reviewer coverage", {
          runId: run.id,
          taskId: task.id,
          round: action.round,
          expected,
          received: roundVerdicts.length,
          errors,
        });
        this.deps.persistence.postSystem(run.id, `Task "${task.planned.id}": ${reason}`);
        this.deps.persistence.updateTask(run.id, task.id, (current) => ({
          ...current,
          reviewGap: true,
        }));
        this.deps.pool.escalateTask(run.id, task.id, reason);
        return;
      }

      this.closeRound(run, task, action.round);
    } catch (error) {
      if (!signal.aborted) {
        const reason = `Review round ${action.round} failed: ${describeError(error)}`;
        this.logger.warn("review round threw unexpectedly", {
          runId: run.id,
          taskId: task.id,
          round: action.round,
          error,
        });
        this.deps.persistence.postSystem(run.id, `Task "${task.planned.id}": ${reason}`);
        this.deps.pool.escalateTask(run.id, task.id, reason);
      }
    } finally {
      for (let i = 0; i < slots.length; i += 1) {
        releaseSlot(i);
      }
    }
  }

  /**
   * Notes the commit the reviewers are about to judge, which is the one a merge will take. Escalates
   * instead when the work edited agent settings, because a reviewer in that folder would load them.
   */
  private async sealForReview(
    run: TeamRun,
    task: TeamTask,
    worktree: { path: string; branch: string; baseRef: string },
    reviewers: readonly string[],
  ): Promise<boolean> {
    const envFile = reviewers.some((profileId) => this.deps.pool.readsProjectEnvFile(profileId));
    const edited = await changedAgentSettings(this.deps.git, worktree.path, worktree.baseRef, {
      envFile,
    });
    if (edited.length > 0) {
      const reason = `${settingsChangedReason(edited)}, so no reviewer was opened. Read those files, then merge branch ${worktree.branch} yourself, or retry the task to start it over`;
      this.deps.persistence.updateTask(run.id, task.id, (current) => ({
        ...current,
        freshRetry: true,
      }));
      this.deps.persistence.postSystem(run.id, `Task "${task.planned.id}": ${reason}`);
      this.deps.pool.escalateTask(run.id, task.id, reason);
      return false;
    }
    const commit = await this.deps.git.headCommit(worktree.path);
    if (commit !== null) {
      this.deps.persistence.updateTask(run.id, task.id, (current) => ({
        ...current,
        reviewedCommit: commit,
      }));
    }
    return true;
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

  /** Scores the first round and hands the task back to the scheduler. */
  private closeRound(run: TeamRun, task: TeamTask, round: number): void {
    if (round === 1) {
      const lessons = this.deps.lessons ?? NOOP_LESSON_GUIDE;
      scoreFirstReview(lessons, this.deps.persistence, run, task.id);
    }
    this.deps.persistence.updateTask(run.id, task.id, (current) => ({
      ...current,
      status: "reviewed",
    }));
  }

  /** An implementation with no change fails its round on that fact alone, so no reviewer is paid. */
  private failUnchanged(run: TeamRun, task: TeamTask, round: number): void {
    const verdict = noChangeVerdict({
      id: this.deps.persistence.idGenerator(),
      taskId: task.id,
      round,
      threadId: task.activeThreadId ?? task.id,
      at: this.deps.persistence.clock(),
    });
    this.deps.persistence.updateTask(run.id, task.id, (current) => ({
      ...current,
      verdicts: [...current.verdicts, verdict],
    }));
    this.deps.persistence.postSystem(
      run.id,
      `Task "${task.planned.id}": no file changed, so no reviewer was opened.`,
    );
    this.closeRound(run, task, round);
  }

  /**
   * Runs the check command on the finished work, so reviewers judge a real result. It informs the
   * review and does not replace it: a check that was already broken before this task must not send
   * every task back. A failing one is compared with the commit the task branched from, and a task
   * that only fails the same way is marked, so that nothing is scored on it.
   */
  private async runCheck(
    run: TeamRun,
    project: Project,
    task: TeamTask,
    worktree: { path: string; baseRef: string } | null,
    round: number,
    signal: AbortSignal,
  ): Promise<{
    check: TaskCheck | null;
    base: BaseCheck | null;
    alreadyFailing: boolean;
    leftovers: ReadonlySet<string>;
  }> {
    const nothing = {
      check: null,
      base: null,
      alreadyFailing: false,
      leftovers: new Set<string>(),
    };
    const command = this.deps.checks.commandFor(run, project);
    if (command === null || worktree === null) return nothing;
    const cwd = worktree.path;
    const result = await this.deps.checks.runIn(
      run,
      { cwd, scope: `team/${run.id}/${task.id}`, command, label: `Task "${task.planned.id}"` },
      signal,
    );
    if (result === null) return nothing;
    const { passed, tail, output } = result;
    const check: TaskCheck = { command, passed, tail, round };
    this.keepCheck(run.id, task.id, check);
    const compared = passed
      ? null
      : await this.deps.checks.compareWithBase(
          run,
          project,
          { command, output, truncated: result.truncated, folder: cwd, commit: worktree.baseRef },
          signal,
        );
    const alreadyFailing = compared?.sameFailure === true;
    if (alreadyFailing) this.keepCheck(run.id, task.id, { ...check, alreadyFailing });
    const leftovers = await pathsChangedSince(this.deps.git, cwd, "HEAD").catch(
      (error: unknown) => {
        this.logger.warn("could not list what the check left behind", { cwd, error });
        return [];
      },
    );
    return { check, base: compared?.base ?? null, alreadyFailing, leftovers: new Set(leftovers) };
  }

  /** Puts a round's check on the task, in place of any earlier one for that round. */
  private keepCheck(runId: string, taskId: string, check: TaskCheck): void {
    this.deps.persistence.updateTask(runId, taskId, (current) => ({
      ...current,
      checks: [...(current.checks ?? []).filter((entry) => entry.round !== check.round), check],
    }));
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
            });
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
        acceptBridgeResult: () => this.deps.bridge.getSubmittedResult(mcp.token),
        clearBridgeResult: () => this.deps.bridge.clearSubmittedResult(mcp.token),
      });
      await authored?.();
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
      this.deps.persistence.updateTask(run.id, task.id, (current) => ({
        ...current,
        result: outcome.value,
        status: "awaiting_review",
      }));
    } catch (error) {
      if (!signal.aborted) {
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
      this.deps.persistence.updateTask(run.id, task.id, (current) => ({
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
      this.deps.persistence.updateTask(run.id, task.id, (current) => ({
        ...current,
        unmergeable: true,
      }));
      this.deps.pool.escalateTask(run.id, task.id, merged.reason);
    } catch (error) {
      if (isIn) {
        this.logger.warn("a step after a merge failed", { runId: run.id, taskId: task.id, error });
      } else if (!signal.aborted) {
        this.deps.pool.escalateTask(run.id, task.id, `Merge failed: ${describeError(error)}`);
      }
    }
  }
}
