import type {
  Failure,
  HumanQuestion,
  WorkflowDefinition,
  WorkflowRun,
  WorkflowStepState,
} from "@chorus/core";

import type { Store } from "@/domain/persistence/store.js";
import type { UnitOfWork } from "@/domain/streams/unitOfWork.js";
import type { CheckCommandRunner } from "@/domain/teams/teamPorts.js";
import type { ThreadServicePort } from "@/domain/threads/threadPorts.js";
import { runGuarded } from "@/lib/guarded.js";
import { getLogger, type Logger } from "@/lib/logger.js";

import { emitRun } from "./automationEvents.js";
import { HumanQueue } from "./humanQueue.js";
import { executeStep, failureNote } from "./workflowSteps.js";
import { compareText, isTerminalRun, isTerminalStep, retryRemainingMs } from "./workflowRuns.js";

/** The note a restart leaves on an agent step it interrupted; the user resumes when ready. */
export const PAUSED_AFTER_RESTART =
  "Paused because the server restarted while the agent step was running. Resume when ready.";

/** How long a retry waits when the database refused it at its planned time. */
const RETRY_AGAIN_MS = 15_000;

export interface WorkflowRunnerDeps {
  store: Store;
  unitOfWork: UnitOfWork;
  threads: ThreadServicePort;
  checkRunner: CheckCommandRunner;
  platform: NodeJS.Platform;
  clock: () => string;
  newId: () => string;
  logger?: Logger;
}

/**
 * Executes a run's steps in order and writes every transition inside one unit of work, so the
 * "automation" stream always sees the same state the database holds. A step that cannot finish
 * stops the loop: an approval waits for an answer, a command retry waits for its timer, a failed
 * agent turn pauses the run for the user to inspect.
 */
export class WorkflowRunner {
  readonly store: Store;
  readonly threads: ThreadServicePort;
  readonly checkRunner: CheckCommandRunner;
  private readonly platform: NodeJS.Platform;
  private readonly unitOfWork: UnitOfWork;
  private readonly clock: () => string;
  private readonly newId: () => string;
  private readonly logger: Logger;
  private readonly human: HumanQueue;
  private readonly drivers = new Map<string, Promise<void>>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly controllers = new Map<string, AbortController>();
  private stopping = false;

  constructor(deps: WorkflowRunnerDeps) {
    this.store = deps.store;
    this.unitOfWork = deps.unitOfWork;
    this.threads = deps.threads;
    this.checkRunner = deps.checkRunner;
    this.platform = deps.platform;
    this.clock = deps.clock;
    this.newId = deps.newId;
    this.logger = deps.logger ?? getLogger("automation.workflowRunner");
    this.human = new HumanQueue({
      store: deps.store,
      unitOfWork: deps.unitOfWork,
      clock: deps.clock,
    });
  }

  /** Drives the run from its checkpoint; a no-op when it is already being driven. */
  start(runId: string): void {
    if (this.stopping || this.drivers.has(runId)) return;
    const controller = new AbortController();
    this.controllers.set(runId, controller);
    const task = this.drive(runId, controller.signal)
      .catch((error: unknown) => {
        this.logger.error("workflow run stopped unexpectedly", { runId, error });
      })
      .finally(() => {
        if (this.controllers.get(runId) === controller) this.controllers.delete(runId);
        this.drivers.delete(runId);
      });
    this.drivers.set(runId, task);
  }

  /** Aborts a run and interrupts its agent thread; persisted state is left as it is. */
  forget(runId: string): void {
    this.clearTimer(runId);
    this.controllers.get(runId)?.abort();
    this.controllers.delete(runId);
    const run = this.store.getWorkflowRun(runId);
    const state = run === null ? undefined : run.stepStates[run.stepIndex];
    if (state?.status !== "running" || state.threadId === null) return;
    void this.threads.interrupt({ threadId: state.threadId }).catch(() => ({ ok: true as const }));
  }

  fail(runId: string, failure: Failure, output: string | null = null): void {
    const run = this.store.getWorkflowRun(runId);
    if (run === null) return;
    this.clearTimer(runId);
    this.patchRun(runId, (current) => ({
      ...current,
      status: "failed",
      failure,
      stepStates: current.stepStates.map((state, index) =>
        index === current.stepIndex && !isTerminalStep(state.status)
          ? { ...state, status: "failed", failure, output, endedAt: this.clock() }
          : state,
      ),
    }));
    this.pumpQueued(run.workflowId);
  }

  pause(runId: string, failure: Failure, threadId: string | null): void {
    const run = this.store.getWorkflowRun(runId);
    if (run === null) return;
    this.patchRun(runId, (current) => ({
      ...current,
      status: "paused",
      failure,
      stepStates: current.stepStates.map((state, index) =>
        index === current.stepIndex && !isTerminalStep(state.status)
          ? { ...state, status: "paused", failure, threadId: threadId ?? state.threadId }
          : state,
      ),
    }));
  }

  /** Settles one run a restart interrupted: agent steps pause, everything else re-runs. */
  recoverRun(run: WorkflowRun): void {
    if (this.stopping || run.status !== "running") {
      if (run.status === "queued") this.pumpQueued(run.workflowId);
      return;
    }
    if (run.stepIndex >= run.stepStates.length) {
      this.complete(run);
      return;
    }
    const workflow = this.store.getWorkflow(run.workflowId);
    const steps = run.steps ?? workflow?.steps;
    const step = steps?.[run.stepIndex];
    const state = run.stepStates[run.stepIndex];
    if (step === undefined || state === undefined) {
      this.fail(run.id, failureNote("The workflow definition is missing from this database"));
      return;
    }
    if (state.status === "completed") {
      this.advance(run);
      if (run.stepIndex + 1 < run.stepStates.length) this.start(run.id);
      return;
    }
    if (state.status === "retrying") {
      const remaining = retryRemainingMs(state.nextRetryAt, this.clock());
      if (remaining <= 0) this.retryNow(run.id);
      else this.armRetry(run.id, remaining);
      return;
    }
    if (state.status === "awaiting_human") {
      this.patchRun(run.id, (current) => ({ ...current, status: "awaiting_human" }));
      return;
    }
    if (state.status === "running" && step.kind === "agent") {
      this.pause(run.id, failureNote(PAUSED_AFTER_RESTART), state.threadId);
      return;
    }
    this.patchStep(run.id, run.stepIndex, {
      status: "pending",
      nextRetryAt: null,
      failure: null,
      startedAt: null,
    });
    this.start(run.id);
  }

  /** Re-runs the current step from its checkpoint, or retries it immediately. */
  resume(runId: string): void {
    if (this.stopping) return;
    const run = this.store.getWorkflowRun(runId);
    if (run === null) return;
    this.clearTimer(runId);
    this.patchRun(runId, (current) => {
      const state = current.stepStates[current.stepIndex];
      const stepStates: WorkflowStepState[] = current.stepStates.map((entry, index) =>
        index === current.stepIndex && state !== undefined && entry.status !== "completed"
          ? { ...entry, status: "pending", nextRetryAt: null, failure: null, endedAt: null }
          : entry,
      );
      return { ...current, status: "running", failure: null, stepStates };
    });
    this.start(runId);
  }

  /** Starts the oldest queued runs of a workflow while it has room under its cap. */
  pumpQueued(workflowId: string): void {
    if (this.stopping) return;
    const workflow = this.store.getWorkflow(workflowId);
    if (workflow === null) return;
    const active = this.store.listWorkflowRuns({ workflowId, activeOnly: true });
    let running = active.filter((run) => run.status !== "queued").length;
    const queued = active
      .filter((run) => run.status === "queued")
      .sort((left, right) => compareText(left.createdAt, right.createdAt));
    for (const run of queued) {
      if (running >= workflow.concurrencyCap) return;
      this.patchRun(run.id, (current) => ({ ...current, status: "running" }));
      this.start(run.id);
      running += 1;
    }
  }

  async shutdown(): Promise<void> {
    this.stopping = true;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    const threads = [...this.drivers.keys()].flatMap((runId) => {
      const run = this.store.getWorkflowRun(runId);
      const state = run?.stepStates[run.stepIndex];
      return state?.status === "running" && state.threadId !== null ? [state.threadId] : [];
    });
    for (const controller of this.controllers.values()) controller.abort();
    await Promise.allSettled(
      threads.map((threadId) => this.threads.interrupt({ threadId }).catch(() => undefined)),
    );
    await Promise.allSettled([...this.drivers.values()]);
    this.controllers.clear();
  }

  private async drive(runId: string, signal: AbortSignal): Promise<void> {
    while (true) {
      if (this.stopping || signal.aborted) return;
      const run = this.store.getWorkflowRun(runId);
      if (run === null || run.status !== "running") return;
      const workflow = this.store.getWorkflow(run.workflowId);
      if (workflow === null) {
        this.fail(runId, failureNote(`Workflow "${run.workflowId}" was deleted`));
        return;
      }
      const steps = run.steps ?? workflow.steps;
      const step = steps[run.stepIndex];
      const state = run.stepStates[run.stepIndex];
      if (step === undefined || state === undefined) {
        this.complete(run);
        return;
      }
      if (state.status === "awaiting_human" || state.status === "retrying") return;
      if (state.status === "completed") {
        this.advance(run);
        continue;
      }
      if (state.status !== "pending" && state.status !== "running") return;
      const stop = await this.runOne(workflow, run, steps, signal);
      if (stop) return;
    }
  }

  private async runOne(
    workflow: WorkflowDefinition,
    run: WorkflowRun,
    steps: WorkflowDefinition["steps"],
    signal: AbortSignal,
  ): Promise<boolean> {
    const step = steps[run.stepIndex];
    const state = run.stepStates[run.stepIndex];
    if (step === undefined || state === undefined) return true;
    const project = this.store.getProject(run.projectId);
    if (project === null) {
      this.fail(run.id, failureNote(`Project "${run.projectId}" was not found`));
      return true;
    }
    const attempts = state.attempts + 1;
    this.patchStep(run.id, run.stepIndex, {
      status: "running",
      attempts,
      startedAt: state.startedAt ?? this.clock(),
      failure: null,
      output: null,
      nextRetryAt: null,
    });
    const result = await executeStep(
      {
        workflow,
        run,
        step,
        attempts,
        cwd: project.path,
        signal,
        platform: this.platform,
        threads: this.threads,
        checkRunner: this.checkRunner,
        newId: this.newId,
        now: this.clock,
        onThread: (threadId, index) => {
          this.patchRun(run.id, (current) => {
            if (isTerminalRun(current.status)) return current;
            return {
              ...current,
              stepStates: current.stepStates.map((entry, position) =>
                position === index ? { ...entry, threadId } : entry,
              ),
            };
          });
        },
      },
      run.stepIndex,
    );
    // A step that genuinely finished is still recorded during shutdown, otherwise a restart would
    // run a non-idempotent command again; nothing else is written and no next step starts.
    const halted = signal.aborted || this.stopping;
    if (halted && result.kind !== "completed") return true;
    switch (result.kind) {
      case "completed": {
        const now = this.clock();
        let finishedRun = false;
        this.patchRun(run.id, (current) => {
          if (isTerminalRun(current.status)) {
            finishedRun = true;
            return current;
          }
          const nextIndex = current.stepIndex + 1;
          const done = nextIndex >= current.stepStates.length;
          finishedRun = done;
          return {
            ...current,
            status: done ? "completed" : current.status,
            failure: done ? null : current.failure,
            stepIndex: nextIndex,
            stepStates: current.stepStates.map((entry, position) =>
              position === current.stepIndex
                ? {
                    ...entry,
                    status: "completed",
                    output: result.output,
                    threadId: result.threadId ?? entry.threadId,
                    endedAt: now,
                    failure: null,
                    nextRetryAt: null,
                  }
                : entry,
            ),
          };
        });
        if (finishedRun) {
          this.pumpQueued(run.workflowId);
          return true;
        }
        return halted;
      }
      case "retrying": {
        const now = Date.parse(this.clock());
        const nextRetryAt = new Date(now + result.delayMinutes * 60_000).toISOString();
        this.patchStep(run.id, run.stepIndex, {
          status: "retrying",
          nextRetryAt,
          failure: result.failure,
          output: result.output,
        });
        this.armRetry(run.id, result.delayMinutes * 60_000);
        return true;
      }
      case "failed":
        this.fail(run.id, result.failure, result.output);
        return true;
      case "awaiting_human":
        this.human.open(run, result.question);
        return true;
      case "paused":
        this.pause(run.id, result.failure, result.threadId);
        return true;
    }
  }

  /** Writes a human's answer and the run transition in one transaction, then resumes or pumps queued runs. */
  completeHuman(answered: HumanQuestion, rejected: boolean): void {
    const outcome = this.human.answer(answered, rejected);
    if (outcome === "resume") this.start(answered.workflowRunId);
    else this.pumpQueued(answered.workflowId);
  }

  private complete(run: WorkflowRun): void {
    this.patchRun(run.id, (current) => ({ ...current, status: "completed", failure: null }));
    this.pumpQueued(run.workflowId);
  }

  private advance(run: WorkflowRun): void {
    const next = run.stepIndex + 1;
    if (next >= run.stepStates.length) {
      this.complete(run);
      return;
    }
    this.patchRun(run.id, (current) => ({ ...current, stepIndex: next }));
  }

  private armRetry(runId: string, delayMs: number): void {
    this.clearTimer(runId);
    const timer = setTimeout(
      () => {
        this.timers.delete(runId);
        const started = runGuarded(this.logger, "workflow retry failed", { runId }, () =>
          this.retryNow(runId),
        );
        if (!started && !this.stopping) this.armRetry(runId, RETRY_AGAIN_MS);
      },
      Math.max(0, delayMs),
    );
    timer.unref?.();
    this.timers.set(runId, timer);
  }

  private retryNow(runId: string): void {
    const run = this.store.getWorkflowRun(runId);
    if (run === null || run.status !== "running") return;
    if (run.stepStates[run.stepIndex]?.status !== "retrying") return;
    this.patchStep(runId, run.stepIndex, { status: "pending", nextRetryAt: null });
    this.start(runId);
  }

  private clearTimer(runId: string): void {
    const timer = this.timers.get(runId);
    if (timer === undefined) return;
    clearTimeout(timer);
    this.timers.delete(runId);
  }

  private patchStep(runId: string, index: number, patch: Partial<WorkflowStepState>): void {
    this.patchRun(runId, (run) => ({
      ...run,
      stepStates: run.stepStates.map((state, position) =>
        position === index ? { ...state, ...patch } : state,
      ),
    }));
  }

  private patchRun(runId: string, mutate: (run: WorkflowRun) => WorkflowRun): void {
    this.unitOfWork.run((tx) => {
      const current = tx.getWorkflowRun(runId);
      if (current === null) return;
      const next: WorkflowRun = { ...mutate(current), updatedAt: this.clock() };
      tx.putWorkflowRun(next);
      emitRun(tx, next);
    });
  }
}
