import {
  briefAfterFailure,
  buildWorkerPrompt,
  isSameModelRef,
  routingFor,
  TaskResultSchema,
  type ModelRef,
  type Project,
  type RoutingContext,
  type TeamAction,
  type TeamRun,
  type TeamTask,
} from "@chorus/core";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import type { Store } from "@/domain/persistence/store.js";
import type { ProviderRegistryPort } from "@/domain/providers/providerPorts.js";
import type { ThreadServicePort } from "@/domain/threads/threadPorts.js";

import { noteBranchAuthor } from "./branchAuthorship.js";
import { FolderRefusedError } from "./folderGuard.js";
import { GO_ON, putDownForQuota } from "./quotaStops.js";
import type { TeamBridge } from "./teamBridge.js";
import type { TeamChecks } from "./teamChecks.js";
import {
  completeWithChanges,
  NOOP_HANDOFF_RECORDER,
  workerHandoff,
  type ChangeScope,
} from "./teamHandoffs.js";
import {
  debateImplementer,
  TeamJudgeRunner,
  type ImplementerRequest,
  type VariantTracker,
} from "./teamJudgeRunner.js";
import {
  buildRoutingContext,
  type AccountStates,
  type TeamPersistence,
} from "./teamPersistence.js";
import { TeamPipelineRunner } from "./teamPipelineRunner.js";
import { NOOP_LESSON_GUIDE, scoreUnusableReply, withExposure } from "./teamLessons.js";
import type { HandoffRecorderPort, LessonGuidePort, WorkerLessons } from "./teamPorts.js";
import { commitIfDirty, describeError, type TeamSessionPool } from "./teamSessionPool.js";
import { isOutOfQuota, runStructuredTurn } from "./teamStructuredTurn.js";
import { TeamVariantRunner } from "./teamVariantRunner.js";
import { resolveSoloAssignee, resolveVariantActions } from "./workerAssignment.js";
import { canReopen, openWorkerPlace } from "./workerPlace.js";

export interface TeamWorkerRunnerDeps {
  store: Store;
  persistence: TeamPersistence;
  threads: ThreadServicePort;
  providers: ProviderRegistryPort;
  git: WorkspaceGit;
  bridge: TeamBridge;
  pool: TeamSessionPool;
  /** Uriel's own runs of the check command, on the attempts a judge will compare. */
  checks: TeamChecks;
  getGlobalActiveSessions: () => Record<string, number>;
  accounts?: AccountStates;
  /** Saves what the task's worker left and readies the task for another account's. */
  handOver: (run: TeamRun, task: TeamTask) => void;
  /** Records each dispatch as a GrokBot handoff; omitted means nothing is recorded. */
  handoffs?: HandoffRecorderPort;
  /** The playbook; omitted means workers get no lessons. */
  lessons?: LessonGuidePort;
}

type StartWorkerAction = Extract<TeamAction, { type: "start_worker" }>;
type StartPipelineStageAction = Extract<TeamAction, { type: "start_pipeline_stage" }>;

/** Runs solo workers and multi-worker variants (`best_of_n` / `debate`), delegating judging. */
export class TeamWorkerRunner {
  private readonly variants = new Map<string, VariantTracker>();
  private readonly group: TeamVariantRunner;
  private readonly judges: TeamJudgeRunner;
  private readonly pipeline: TeamPipelineRunner;
  private readonly handoffs: HandoffRecorderPort;
  private readonly lessons: LessonGuidePort;

  constructor(private readonly deps: TeamWorkerRunnerDeps) {
    this.handoffs = deps.handoffs ?? NOOP_HANDOFF_RECORDER;
    this.lessons = deps.lessons ?? NOOP_LESSON_GUIDE;
    this.group = new TeamVariantRunner({
      persistence: deps.persistence,
      git: deps.git,
      pool: deps.pool,
      variants: this.variants,
      handoffs: this.handoffs,
      lessons: this.lessons,
      runResultTurn: (...args) => this.runResultTurn(...args),
    });
    this.judges = new TeamJudgeRunner({
      persistence: deps.persistence,
      threads: deps.threads,
      providers: deps.providers,
      git: deps.git,
      checks: deps.checks,
      pool: deps.pool,
      variants: this.variants,
      handoffs: this.handoffs,
    });
    this.pipeline = new TeamPipelineRunner({
      store: deps.store,
      persistence: deps.persistence,
      threads: deps.threads,
      providers: deps.providers,
      git: deps.git,
      bridge: deps.bridge,
      pool: deps.pool,
      getGlobalActiveSessions: deps.getGlobalActiveSessions,
      accounts: deps.accounts,
      handoffs: this.handoffs,
      lessons: this.lessons,
    });
  }

  clearVariant(taskId: string): void {
    this.variants.delete(taskId);
  }

  attemptsOf(taskId: string): number {
    return this.group.underWay(taskId);
  }

  callOffAttempts(taskId: string): void {
    this.group.callOff(taskId);
  }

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
    const routing = routingFor(task, this.routingCtx(run, project));

    if (isSolo) {
      const choice = resolveSoloAssignee(run, task, first.assignee, routing);
      if (choice.kind === "defer") return;

      const assignee = choice.assignee;
      const isOwn = task.assignee !== null && isSameModelRef(task.assignee, assignee);
      if (task.cutOffThreadId !== undefined && !(isOwn && canReopen(this.deps.store, task))) {
        this.deps.handOver(run, task);
        return;
      }
      this.markTaskRunning(run.id, task, nextAttempts, assignee);
      this.deps.pool.increment("workers", assignee.profileId);
      const { title } = task.planned;
      this.deps.pool.track(
        this.runImplementer(run, project, task, assignee, {
          ...(task.approach === undefined
            ? { branchTag: "", title: `Worker: ${title}`, failPrefix: "Worker" }
            : debateImplementer(title)),
          dirSuffix: `a${nextAttempts}`,
          approach: task.approach,
          signal,
        }).finally(() => {
          this.deps.pool.decrement("workers", assignee.profileId);
          onSettled();
        }),
      );
      return;
    }

    const resolvedActions = resolveVariantActions(run, task, actions, routing);
    if (resolvedActions.kind === "defer") return;

    this.markTaskRunning(run.id, task, nextAttempts, null);
    this.group.dispatch(
      { run, project, task, attempt: nextAttempts, signal },
      resolvedActions.actions,
      onSettled,
    );
  }

  dispatchJudge(
    run: TeamRun,
    project: Project,
    task: TeamTask,
    judge: ModelRef,
    signal: AbortSignal,
    onSettled: () => void,
  ): void {
    this.judges.dispatchJudge(run, project, task, judge, signal, onSettled);
  }

  dispatchPipelineStage(
    run: TeamRun,
    project: Project,
    task: TeamTask,
    action: StartPipelineStageAction,
    signal: AbortSignal,
    onSettled: () => void,
  ): void {
    this.pipeline.dispatchPipelineStage(run, project, task, action, signal, onSettled);
  }

  private markTaskRunning(
    runId: string,
    task: TeamTask,
    attempts: number,
    assignee: ModelRef | null,
  ): void {
    if (task.cutOffThreadId !== undefined) {
      this.deps.persistence.updateTask(runId, task.id, (current) => ({
        ...current,
        status: "running",
        cutOffThreadId: undefined,
      }));
      return;
    }
    const keepsReview = task.priorAttempt?.keepsReview === true;
    this.deps.persistence.updateTask(runId, task.id, (current) => ({
      ...current,
      status: "running",
      attempts,
      assignee: assignee ?? current.assignee,
      activeThreadId: null,
      branch: null,
      result: null,
      escalation: null,
      ...(keepsReview ? {} : { verdicts: [], reviewRound: 0, checks: undefined }),
      lessons: undefined,
      judgeSeed: undefined,
      candidateProfileIds: undefined,
    }));
  }

  private async runImplementer(
    run: TeamRun,
    project: Project,
    task: TeamTask,
    assignee: ModelRef,
    opts: ImplementerRequest,
  ): Promise<void> {
    const handoff = this.handoffs.open(workerHandoff(task, assignee, opts.title));
    let scope: ChangeScope | null = null;
    let threadId: string | null = null;
    try {
      const place = await openWorkerPlace(this.deps, { run, project, task }, assignee, opts);
      if (place === null) return;
      const { opened, worktree, continued, resumed } = place;
      scope = { cwd: worktree.path, ref: worktree.baseRef };
      threadId = opened.thread.id;
      const lessons = this.lessons.forWorker({ run, task, attempt: null });
      this.deps.persistence.updateTask(run.id, task.id, (current) => ({
        ...current,
        activeThreadId: opened.thread.id,
        branch: worktree.branch,
        assignee,
        lessons: withExposure(current.lessons, opened.thread.id, lessons),
      }));
      const authored = await noteBranchAuthor(this.deps, {
        runId: run.id,
        taskId: task.id,
        profileId: assignee.profileId,
        cwd: worktree.path,
        freshBranch: !continued,
        measure: "files",
        signal: opts.signal,
      });
      const brief = withApproach(task.planned.brief, opts.approach);
      const outcome = await this.runResultTurn(
        run,
        project,
        task,
        opened,
        resumed ? brief : briefAfterFailure(brief, task.priorAttempt, continued),
        null,
        lessons,
        opts.signal,
        resumed,
      );
      await authored();
      if (isOutOfQuota(outcome) && !opts.signal.aborted) {
        const { thread } = opened;
        await putDownForQuota(
          this.deps,
          { run, task, thread, reason: outcome.reason },
          { status: "ready", cutOffThreadId: thread.id, approach: opts.approach },
        );
        return;
      }
      if (!outcome.ok) {
        if (!opts.signal.aborted) {
          if (outcome.unusableReply === true) {
            scoreUnusableReply(this.lessons, this.deps.persistence, run, task.id, opened.thread.id);
          }
          this.deps.pool.escalateTask(
            run.id,
            task.id,
            `${opts.failPrefix} failed: ${outcome.reason}`,
          );
        }
        return;
      }
      await commitIfDirty(this.deps.git, worktree.path, `team(${run.id}): ${task.planned.id}`);
      if (opts.signal.aborted) return;
      this.deps.pool.endPhase(run.id, task.id, (current) => ({
        ...current,
        result: outcome.value,
        status: "awaiting_review",
        escalation: null,
      }));
    } catch (error) {
      if (opts.signal.aborted) return;
      if (error instanceof FolderRefusedError) {
        this.deps.pool.refuseFolder(run.id, task, error.message);
      } else {
        this.deps.pool.escalateTask(
          run.id,
          task.id,
          `${opts.failPrefix} failed: ${describeError(error)}`,
        );
      }
    } finally {
      // It waits for reviewers now, or for the owner when it failed.
      if (threadId !== null && !opts.signal.aborted) await this.deps.pool.restThread(threadId);
      await completeWithChanges(handoff, this.deps.git, scope);
    }
  }

  private async runResultTurn(
    run: TeamRun,
    project: Project,
    task: TeamTask,
    opened: ReturnType<TeamSessionPool["openAgentThread"]>,
    brief: string,
    variant: StartWorkerAction["variant"],
    lessons: WorkerLessons,
    signal: AbortSignal,
    resumed = false,
  ) {
    const cwd = opened.thread.worktree?.path ?? null;
    const merged = await this.deps.pool.mergedWork(run.id, task, cwd);
    const prompt = buildWorkerPrompt({
      task: { ...task.planned, brief },
      goal: run.goal,
      planSummary: run.plan?.summary ?? run.goal,
      ...merged,
      checkCommand: run.options.checkCommand ?? project.checkCommand,
      variant,
      lessons: lessons.rules,
    });
    return runStructuredTurn({
      threads: this.deps.threads,
      threadId: opened.thread.id,
      prompt: resumed ? `${GO_ON}\n\n${prompt}` : prompt,
      tag: "chorus-result",
      schema: TaskResultSchema,
      mcpServers: opened.mcpServers,
      signal,
      seat: this.deps.pool.seats.of("workers", opened.thread.profileId),
      acceptBridgeResult: () => this.deps.bridge.getSubmittedResult(opened.token),
      clearBridgeResult: () => this.deps.bridge.clearSubmittedResult(opened.token),
    });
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

function withApproach(brief: string, approach: string | undefined): string {
  if (approach === undefined) return brief;
  return `${brief}\n\n## Synthesized Approach (from team debate)\n${approach}`;
}
