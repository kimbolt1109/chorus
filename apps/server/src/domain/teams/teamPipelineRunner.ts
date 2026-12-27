import {
  briefAfterFailure,
  buildWorkerPrompt,
  clampPermissionMode,
  isSameModelRef,
  priorAttemptOf,
  routingFor,
  TaskResultSchema,
  type ModelRef,
  type PipelineStage,
  type PipelineProgress,
  type PipelineStageRecord,
  type Project,
  type RoutingContext,
  type TaskResult,
  type TeamAction,
  type TeamRun,
  type TeamTask,
} from "@chorus/core";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import type { Store } from "@/domain/persistence/store.js";
import type { ProviderRegistryPort } from "@/domain/providers/providerPorts.js";
import type { ThreadServicePort } from "@/domain/threads/threadPorts.js";
import { worktreePathKey } from "@/domain/threads/threadWorkspace.js";

import { noteBranchAuthor } from "./branchAuthorship.js";
import { lastWordsOf } from "./lastWords.js";
import { GO_ON, OUT_OF_QUOTA, putDownForQuota } from "./quotaStops.js";
import { keepLeftFiles, lostGitNotice, moveAside } from "./taskFolders.js";
import type { TeamBridge } from "./teamBridge.js";
import {
  completeWithChanges,
  NOOP_HANDOFF_RECORDER,
  workerHandoff,
  type ChangeScope,
} from "./teamHandoffs.js";
import {
  buildRoutingContext,
  type AccountStates,
  type TeamPersistence,
} from "./teamPersistence.js";
import { NOOP_LESSON_GUIDE, scoreUnusableReply, withExposure } from "./teamLessons.js";
import type { HandoffRecorderPort, LessonGuidePort } from "./teamPorts.js";
import { commitIfDirty, describeError, type TeamSessionPool } from "./teamSessionPool.js";
import { isOutOfQuota, runStructuredTurn } from "./teamStructuredTurn.js";
import { resolveStageAssignee } from "./workerAssignment.js";
import { reopenCutOff } from "./workerPlace.js";

export interface TeamPipelineRunnerDeps {
  store: Store;
  persistence: TeamPersistence;
  threads: ThreadServicePort;
  providers: ProviderRegistryPort;
  git: WorkspaceGit;
  bridge: TeamBridge;
  pool: TeamSessionPool;
  getGlobalActiveSessions: () => Record<string, number>;
  accounts?: AccountStates;
  /** Records each stage as a GrokBot handoff; omitted means nothing is recorded. */
  handoffs?: HandoffRecorderPort;
  /** The playbook; omitted means stages get no lessons. */
  lessons?: LessonGuidePort;
}

type StartPipelineStageAction = Extract<TeamAction, { type: "start_pipeline_stage" }>;
type StageWorktree = { path: string; branch: string; baseRef: string };

/**
 * Runs a `pipeline` task one stage at a time in a single shared worktree: every stage commits
 * before the next one starts, and the task keeps the worktree and its completed stages whenever
 * a stage fails or the server restarts.
 */
export class TeamPipelineRunner {
  private readonly handoffs: HandoffRecorderPort;
  private readonly lessons: LessonGuidePort;

  constructor(private readonly deps: TeamPipelineRunnerDeps) {
    this.lessons = deps.lessons ?? NOOP_LESSON_GUIDE;
    this.handoffs = deps.handoffs ?? NOOP_HANDOFF_RECORDER;
  }

  dispatchPipelineStage(
    run: TeamRun,
    project: Project,
    task: TeamTask,
    action: StartPipelineStageAction,
    signal: AbortSignal,
    onSettled: () => void,
  ): void {
    const stages = task.planned.stages ?? [];
    const stage = stages[action.stageIndex];
    if (stage === undefined || stage.id !== action.stageId) {
      this.deps.pool.escalateTask(
        run.id,
        task.id,
        `Pipeline stage ${action.stageIndex + 1} (${action.stageId}) is not in the plan`,
      );
      onSettled();
      return;
    }
    const choice = resolveStageAssignee(
      run,
      task,
      stage,
      action.assignee,
      routingFor(task, this.routingCtx(run, project)),
    );
    if (choice.kind === "defer") return;

    const assignee = choice.assignee;
    // Marked before the worktree is resolved so a scheduler pass cannot start this stage twice.
    this.deps.persistence.updateTask(run.id, task.id, (current) => ({
      ...current,
      status: "running",
      attempts: current.attempts + 1,
      assignee,
      escalation: null,
      cutOffThreadId: undefined,
      pipeline: pipelineProgress(current, action.stageIndex),
    }));
    this.deps.pool.increment("workers", assignee.profileId);
    this.deps.pool.track(
      this.runStage(run, project, task, action, stage, stages, assignee, signal).finally(() => {
        this.deps.pool.decrement("workers", assignee.profileId);
        onSettled();
      }),
    );
  }

  private async runStage(
    run: TeamRun,
    project: Project,
    task: TeamTask,
    action: StartPipelineStageAction,
    stage: PipelineStage,
    stages: readonly PipelineStage[],
    assignee: ModelRef,
    signal: AbortSignal,
  ): Promise<void> {
    const handoff = this.handoffs.open(
      workerHandoff(
        task,
        assignee,
        `Stage ${action.stageIndex + 1}/${stages.length} (${stage.title}): ${task.planned.title}`,
        stage.kind,
      ),
    );
    let scope: ChangeScope | null = null;
    let openedThreadId: string | null = null;
    try {
      const isOwn = task.assignee !== null && isSameModelRef(task.assignee, assignee);
      const cutOff = isOwn ? reopenCutOff(this.deps, run, task) : null;
      const { worktree, created } =
        cutOff === null
          ? await this.resolveWorktree(run, project, task)
          : { worktree: cutOff.worktree, created: false };
      if (signal.aborted) {
        if (created) await this.deps.pool.removeWorktreeSafely(project.path, worktree.path);
        return;
      }
      scope = { cwd: worktree.path, ref: worktree.baseRef };
      // Persist the shared branch and worktree before opening the stage thread so recovery and
      // cleanup always know where stage commits live even if thread creation fails.
      this.deps.persistence.updateTask(run.id, task.id, (current) => ({
        ...current,
        assignee,
        branch: worktree.branch,
        pipeline: pipelineProgress(current, action.stageIndex, worktree),
      }));

      const previousStages = (task.pipeline?.completedStages ?? []).map((record) => ({
        stageId: record.stageId,
        title: record.title,
        summary: record.result.summary,
        filesChanged: record.result.filesChanged,
      }));
      const open = () =>
        this.deps.pool.openAgentThread({
          runId: run.id,
          projectId: project.id,
          taskId: task.id,
          role: "worker",
          title: `Stage ${action.stageIndex + 1}/${stages.length} (${stage.title}): ${task.planned.title}`,
          modelRef: assignee,
          mode: clampPermissionMode("full", project.defaultMode),
          worktree,
        });
      const opened = cutOff?.opened ?? open();
      openedThreadId = opened.thread.id;
      const lessons = this.lessons.forWorker({ run, task, attempt: null });
      this.deps.persistence.updateTask(run.id, task.id, (current) => ({
        ...current,
        activeThreadId: opened.thread.id,
        workerThreadIds: [...new Set([...current.workerThreadIds, opened.thread.id])],
        lessons: withExposure(current.lessons, opened.thread.id, lessons),
      }));

      const authored = await noteBranchAuthor(this.deps, {
        runId: run.id,
        taskId: task.id,
        profileId: assignee.profileId,
        cwd: worktree.path,
        freshBranch: worktree.branch !== task.branch,
        // What a failed stage leaves uncommitted is reset before the next one starts.
        measure: "commit",
      });
      const merged = await this.deps.pool.mergedWork(run.id, task, worktree.path);
      // The folder was reset above, so nothing of a failed stage's own work is in it. What a stage
      // had done when its account ran out of quota is committed, and still there.
      const isUnfinished = task.priorAttempt?.stageId === stage.id;
      const { brief } = task.planned;
      const prompt = buildWorkerPrompt({
        task: {
          ...task.planned,
          brief: cutOff ? brief : briefAfterFailure(brief, task.priorAttempt, isUnfinished),
        },
        goal: run.goal,
        planSummary: run.plan?.summary ?? run.goal,
        ...merged,
        checkCommand: run.options.checkCommand ?? project.checkCommand,
        variant: null,
        pipelineStage: {
          index: action.stageIndex,
          total: stages.length,
          stage,
          previousStages,
        },
        lessons: lessons.rules,
      });
      const outcome = await runStructuredTurn({
        threads: this.deps.threads,
        threadId: opened.thread.id,
        prompt: cutOff ? `${GO_ON}\n\n${prompt}` : prompt,
        tag: "chorus-result",
        schema: TaskResultSchema,
        mcpServers: opened.mcpServers,
        signal,
        seat: this.deps.pool.seats.of("workers", assignee.profileId),
        acceptBridgeResult: () => this.deps.bridge.getSubmittedResult(opened.token),
        clearBridgeResult: () => this.deps.bridge.clearSubmittedResult(opened.token),
      });

      if (isOutOfQuota(outcome) && !signal.aborted) {
        const { thread } = opened;
        const left = { ...task, activeThreadId: thread.id, escalation: OUT_OF_QUOTA };
        const prior = priorAttemptOf(left, lastWordsOf(this.deps.store, left));
        await putDownForQuota(
          this.deps,
          { run, task, thread, reason: outcome.reason },
          {
            status: "ready",
            cutOffThreadId: thread.id,
            priorAttempt: { ...prior, stageId: stage.id },
          },
        );
        await authored();
        openedThreadId = null;
        return;
      }
      if (!outcome.ok) {
        await authored();
        await this.deps.pool.closeThread(opened.thread.id);
        openedThreadId = null;
        if (!signal.aborted) {
          if (outcome.unusableReply === true) {
            scoreUnusableReply(this.lessons, this.deps.persistence, run, task.id, opened.thread.id);
          }
          this.deps.pool.escalateTask(
            run.id,
            task.id,
            `Pipeline stage "${stage.id}" (${action.stageIndex + 1}/${stages.length}) failed: ${outcome.reason}`,
          );
        }
        return;
      }
      await commitIfDirty(
        this.deps.git,
        worktree.path,
        `team(${run.id}): ${task.planned.id} stage ${stage.id}`,
      );
      await authored();
      if (signal.aborted) {
        await this.deps.pool.closeThread(opened.thread.id);
        openedThreadId = null;
        return;
      }

      const record: PipelineStageRecord = {
        stageId: stage.id,
        title: stage.title,
        threadId: opened.thread.id,
        assignee,
        result: outcome.value,
        completedAt: this.deps.persistence.clock(),
      };
      const latest = this.deps.persistence.listTasks(run.id).find((entry) => entry.id === task.id);
      const completedStages = [...(latest?.pipeline?.completedStages ?? []), record];
      const final = action.stageIndex + 1 >= stages.length;
      this.deps.persistence.updateTask(run.id, task.id, (current) => ({
        ...current,
        status: final ? "awaiting_review" : "ready",
        attempts: 0,
        restarts: undefined,
        assignee: final ? assignee : null,
        activeThreadId: opened.thread.id,
        escalation: null,
        priorAttempt: isUnfinished ? undefined : current.priorAttempt,
        ...(final ? { result: combineStageResults(completedStages) } : {}),
        pipeline: pipelineProgress(
          current,
          final ? stages.length : action.stageIndex + 1,
          worktree,
          completedStages,
        ),
      }));
      if (final) {
        await this.deps.pool.restThread(opened.thread.id);
      } else {
        this.deps.persistence.postSystem(
          run.id,
          `Pipeline stage ${action.stageIndex + 1}/${stages.length} (${stage.title}) finished. The next stage continues in the same worktree.`,
        );
        await this.deps.pool.closeThread(opened.thread.id);
        openedThreadId = null;
      }
    } catch (error) {
      if (openedThreadId !== null) {
        await this.deps.pool.closeThread(openedThreadId);
        openedThreadId = null;
      }
      if (!signal.aborted) {
        this.deps.pool.escalateTask(
          run.id,
          task.id,
          `Pipeline stage "${stage.id}" (${action.stageIndex + 1}/${stages.length}) failed: ${describeError(error)}`,
        );
      }
    } finally {
      await completeWithChanges(handoff, this.deps.git, scope);
    }
  }

  /**
   * Reuses the stage worktree from the task's own progress (resetting dirty leftovers from an
   * aborted attempt), reattaches it to the task branch when only the directory is gone, and
   * otherwise creates both for the first stage. The reset is destructive, so it only runs on a
   * directory git lists as a worktree of this project on the task branch; any other directory
   * (even one inside some other work tree) is treated as missing and never touched.
   */
  private async resolveWorktree(
    run: TeamRun,
    project: Project,
    task: TeamTask,
  ): Promise<{ worktree: StageWorktree; created: boolean }> {
    const baseRef = task.pipeline?.baseRef ?? run.baseRef ?? "HEAD";
    const existingPath = task.pipeline?.worktreePath ?? null;
    if (
      existingPath !== null &&
      task.branch !== null &&
      (await this.deps.git.isRepository(existingPath)) &&
      (await this.isTaskWorktree(project.path, existingPath, task.branch))
    ) {
      await this.clearLeftovers(run, task, existingPath);
      return { worktree: { path: existingPath, branch: task.branch, baseRef }, created: false };
    }
    if (task.branch !== null) {
      const { branches } = await this.deps.git.branches(project.path);
      if (branches.includes(task.branch)) {
        await this.freeBranch(run, project.path, task, task.branch);
        const worktree = await this.deps.pool.createWorkerWorktree(run, project, task, "pipe", "", {
          existingBranch: task.branch,
        });
        return { worktree, created: true };
      }
    }
    const worktree = await this.deps.pool.createWorkerWorktree(run, project, task, "pipe", "");
    return { worktree, created: true };
  }

  /** The stage starts from the last commit; what a cut-off or failed one left is kept in a copy. */
  private async clearLeftovers(run: TeamRun, task: TeamTask, cwd: string): Promise<void> {
    const { git, persistence } = this.deps;
    const kept = await keepLeftFiles(git, cwd, `team/${run.id}/${task.id}`);
    if (kept !== null) {
      persistence.postSystem(
        run.id,
        `Task "${task.planned.id}": the stage starts again from the last commit; ${kept}`,
      );
    }
    await git.resetWorktreeClean?.(cwd);
  }

  private async isTaskWorktree(
    projectPath: string,
    worktreePath: string,
    branch: string,
  ): Promise<boolean> {
    const listed = await this.deps.git.listWorktrees(projectPath).catch(() => []);
    const key = worktreePathKey(worktreePath);
    return listed.some(
      (info) =>
        info.branch === branch && info.missing !== true && worktreePathKey(info.path) === key,
    );
  }

  /** Git gives a branch to one folder only, so the task's old one goes, or else its record. */
  private async freeBranch(
    run: TeamRun,
    projectPath: string,
    task: TeamTask,
    branch: string,
  ): Promise<void> {
    const { git, pool, persistence } = this.deps;
    const recorded = task.pipeline?.worktreePath ?? null;
    const ownKey = recorded === null ? null : worktreePathKey(recorded);
    for (const info of await git.listWorktrees(projectPath).catch(() => [])) {
      const isOwn = worktreePathKey(info.path) === ownKey;
      if (isOwn && info.missing === true) {
        const kept = await moveAside(info.path);
        if (kept !== null) persistence.postSystem(run.id, lostGitNotice(task, kept));
        await git.removeWorktree(projectPath, info.path);
      } else if (isOwn || (info.branch === branch && !(await git.isRepository(info.path)))) {
        await pool.removeWorktreeSafely(projectPath, info.path);
      }
    }
  }

  private routingCtx(run: TeamRun, project: Project): RoutingContext {
    return buildRoutingContext({
      entries: this.deps.providers.listEntries(),
      now: this.deps.persistence.now(),
      options: run.options,
      activeSessions: this.deps.getGlobalActiveSessions(),
      workerMode: project.defaultMode,
      accounts: this.deps.accounts,
    });
  }
}

/** The task's progress with `currentStageIndex` moved, keeping every completed stage and worktree. */
function pipelineProgress(
  task: TeamTask,
  currentStageIndex: number,
  worktree?: StageWorktree,
  completedStages?: PipelineStageRecord[],
): PipelineProgress {
  return {
    currentStageIndex,
    completedStages: completedStages ?? task.pipeline?.completedStages ?? [],
    worktreePath: worktree?.path ?? task.pipeline?.worktreePath ?? null,
    baseRef: worktree?.baseRef ?? task.pipeline?.baseRef ?? null,
  };
}

/** The task result a pipeline reports once every stage is done, in stage order. */
export function combineStageResults(records: readonly PipelineStageRecord[]): TaskResult {
  return {
    summary: records
      .map((record) => `Stage ${record.stageId} (${record.title}): ${record.result.summary}`)
      .join("\n"),
    filesChanged: [...new Set(records.flatMap((record) => record.result.filesChanged))],
    checks: records.flatMap((record) => record.result.checks),
    openQuestions: records.flatMap((record) => record.result.openQuestions),
  };
}
