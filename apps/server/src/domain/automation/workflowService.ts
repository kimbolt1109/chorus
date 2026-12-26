import { randomBytes } from "node:crypto";

import {
  ConflictError,
  NotFoundError,
  ValidationError,
  WorkflowDefinitionSchema,
  type HumanQuestion,
  type RpcParams,
  type WorkflowDefinition,
  type WorkflowRun,
  type WorkflowTrigger,
  type WorkflowTriggerInput,
} from "@chorus/core";

import type { Store, StoreWriter } from "@/domain/persistence/store.js";
import type { UnitOfWork } from "@/domain/streams/unitOfWork.js";
import type { CheckCommandRunner } from "@/domain/teams/teamPorts.js";
import type { ThreadServicePort } from "@/domain/threads/threadPorts.js";
import { runGuarded } from "@/lib/guarded.js";
import { getLogger, type Logger } from "@/lib/logger.js";

import { commandStepProblem } from "./commandStepPolicy.js";
import { emitRun, emitWorkflow, emitWorkflowRemoved } from "./automationEvents.js";
import type {
  WebhookDispatch,
  WebhookPayload,
  WebhookTarget,
  WorkflowServicePort,
} from "./automationPorts.js";
import { isDue } from "./scheduleClock.js";
import {
  WebhookPolicy,
  assertNotHiddenCopy,
  frameUntrustedPayload,
  sanitizeWebhookHeaders,
} from "./webhookPolicy.js";
import { cancelStoredRun, cancelWaitingTimedRuns, waitingTimedRuns } from "./workflowCancel.js";
import { WorkflowRunner } from "./workflowRunner.js";
import {
  compareText,
  createWorkflowRun,
  findTimedTrigger,
  findWebhookTrigger,
  isTerminalRun,
  nextRunAtFor,
  subjectOf,
} from "./workflowRuns.js";

export const WORKFLOW_TICK_INTERVAL_MS = 15_000;

type WorkflowTimes = Partial<Pick<WorkflowDefinition, "lastRunAt" | "nextRunAt">>;

export interface WorkflowServiceDeps {
  store: Store;
  unitOfWork: UnitOfWork;
  threads: ThreadServicePort;
  checkRunner: CheckCommandRunner;
  /** The OS command steps run on; a Windows shell cannot take workflow data in `%VAR%` form. */
  platform: NodeJS.Platform;
  policy: WebhookPolicy;
  clock?: () => string;
  newId?: () => string;
  logger?: Logger;
  /** Timer loop period for due triggers; the integration tests shrink it. */
  tickIntervalMs?: number;
}

/** Owns durable multi-step workflows: definitions, runs, the human queue and local webhooks. */
export class WorkflowService implements WorkflowServicePort {
  private readonly store: Store;
  private readonly unitOfWork: UnitOfWork;
  private readonly policy: WebhookPolicy;
  private readonly clock: () => string;
  private readonly newId: () => string;
  private readonly logger: Logger;
  private readonly runner: WorkflowRunner;
  private readonly platform: NodeJS.Platform;
  private readonly tickIntervalMs: number;
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private stopping = false;
  /** Workflows whose timed slots are being skipped, so the log says it once. */
  private readonly skipping = new Set<string>();

  constructor(deps: WorkflowServiceDeps) {
    this.store = deps.store;
    this.unitOfWork = deps.unitOfWork;
    this.policy = deps.policy;
    this.platform = deps.platform;
    this.clock = deps.clock ?? (() => new Date().toISOString());
    this.newId = deps.newId ?? (() => crypto.randomUUID());
    this.logger = deps.logger ?? getLogger("automation.workflows");
    this.tickIntervalMs = deps.tickIntervalMs ?? WORKFLOW_TICK_INTERVAL_MS;
    this.runner = new WorkflowRunner({
      store: deps.store,
      unitOfWork: deps.unitOfWork,
      threads: deps.threads,
      checkRunner: deps.checkRunner,
      platform: deps.platform,
      clock: this.clock,
      newId: this.newId,
      logger: this.logger,
    });
  }

  list(): WorkflowDefinition[] {
    return this.store.listWorkflows();
  }

  async save(params: RpcParams<"workflows.save">): Promise<WorkflowDefinition> {
    const input = params.workflow;
    if (this.store.getProject(input.projectId) === null) {
      throw new NotFoundError("Project", input.projectId);
    }
    const stepIds = new Set(input.steps.map((step) => step.id));
    if (stepIds.size !== input.steps.length) {
      throw new ValidationError("Step ids must be unique within a workflow");
    }
    for (const step of input.steps) {
      if (step.kind !== "command") continue;
      const problem = commandStepProblem(step.command, this.platform);
      if (problem !== null) throw new ValidationError(`Step "${step.title}": ${problem}`);
    }
    const existing = input.id === undefined ? null : this.store.getWorkflow(input.id);
    const now = this.clock();
    const rawTriggers: WorkflowTriggerInput[] = input.triggers ?? [{ kind: "manual" }];
    rawTriggers.forEach(assertNotHiddenCopy);
    const filledTriggers = rawTriggers.map(fillWebhookToken);
    const base = WorkflowDefinitionSchema.parse({
      id: existing?.id ?? input.id ?? this.newId(),
      name: input.name,
      description: input.description,
      projectId: input.projectId,
      enabled: input.enabled,
      steps: input.steps,
      triggers: filledTriggers,
      concurrencyCap: input.concurrencyCap,
      tags: input.tags,
      nextRunAt: null,
      lastRunAt: existing?.lastRunAt ?? null,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    });
    const keepNextRunAt =
      existing !== null &&
      existing.enabled &&
      base.enabled &&
      existing.nextRunAt !== null &&
      timedTriggersEqual(existing.triggers, base.triggers);
    const workflow = WorkflowDefinitionSchema.parse({
      ...base,
      nextRunAt: keepNextRunAt ? existing.nextRunAt : nextRunAtFor(base, new Date(now)),
    });
    this.unitOfWork.run((tx) => {
      tx.putWorkflow(workflow);
      emitWorkflow(tx, workflow);
      if (!workflow.enabled) cancelWaitingTimedRuns(tx, workflow.id, 0, now);
    });
    return workflow;
  }

  async remove(params: RpcParams<"workflows.delete">): Promise<{ ok: true }> {
    const workflow = this.requireWorkflow(params.workflowId);
    for (const run of this.store.listWorkflowRuns({ workflowId: workflow.id, activeOnly: true })) {
      this.runner.forget(run.id);
    }
    this.unitOfWork.run((tx) => {
      tx.deleteWorkflow(workflow.id);
      emitWorkflowRemoved(tx, workflow.id);
    });
    return { ok: true };
  }

  async start(params: RpcParams<"workflows.start">): Promise<WorkflowRun> {
    if (this.stopping) throw new ConflictError("Server is shutting down");
    const workflow = this.requireWorkflow(params.workflowId);
    const run = this.createRun(workflow, {
      triggerKind: "manual",
      input: params.input ?? "",
      subject: params.subject ?? null,
    });
    this.persistRun(run, { lastRunAt: run.createdAt });
    return this.store.getWorkflowRun(run.id) ?? run;
  }

  async resume(params: RpcParams<"workflows.resume">): Promise<WorkflowRun> {
    if (this.stopping) throw new ConflictError("Server is shutting down");
    const run = this.requireRun(params.runId);
    const state = run.stepStates[run.stepIndex];
    const resumable =
      run.status === "paused" || (run.status === "running" && state?.status === "retrying");
    if (!resumable) {
      throw new ConflictError(`Workflow run "${run.id}" is ${run.status}, not paused or retrying`);
    }
    this.runner.forget(run.id);
    this.runner.resume(run.id);
    return this.store.getWorkflowRun(run.id) ?? run;
  }

  async cancel(params: RpcParams<"workflows.cancel">): Promise<{ ok: true }> {
    const run = this.requireRun(params.runId);
    if (isTerminalRun(run.status)) {
      throw new ConflictError(`Workflow run "${run.id}" is already ${run.status}`);
    }
    this.runner.forget(run.id);
    const now = this.clock();
    this.unitOfWork.run((tx) => cancelStoredRun(tx, run.id, now));
    this.runner.pumpQueued(run.workflowId);
    return { ok: true };
  }

  async answerQuestion(params: RpcParams<"humanQueue.answer">): Promise<HumanQuestion> {
    const question = this.store.getHumanQuestion(params.questionId);
    if (question === null) throw new NotFoundError("Human question", params.questionId);
    if (question.status !== "open") {
      throw new ConflictError(`Human question "${question.id}" is already ${question.status}`);
    }
    if (question.requireReason && (params.reason === undefined || params.reason.trim() === "")) {
      throw new ValidationError("A written reason is required");
    }
    const run = this.requireRun(question.workflowRunId);
    if (run.stepStates[run.stepIndex]?.stepId !== question.stepId) {
      throw new ConflictError(
        `Workflow run "${run.id}" is no longer waiting for "${question.stepId}"`,
      );
    }
    const answered: HumanQuestion = {
      ...question,
      status: "answered",
      answer: params.answer,
      reason: params.reason ?? null,
      resolvedAt: this.clock(),
    };
    const rejected =
      question.kind === "approval" && params.answer.trim().toLowerCase() === "reject";
    this.runner.completeHuman(answered, rejected);
    return answered;
  }

  findWebhookTarget(token: string): WebhookTarget | null {
    for (const workflow of this.store.listWorkflows()) {
      if (!workflow.enabled) continue;
      const trigger = findWebhookTrigger(workflow, token);
      if (trigger === undefined) continue;
      return {
        kind: "workflow",
        targetId: workflow.id,
        token: trigger.token,
        hmacSecret: trigger.hmacSecret,
        coalesceSeconds: trigger.coalesceSeconds,
        duplicateKeyHeader: null,
      };
    }
    return null;
  }

  async triggerByWebhook(target: WebhookTarget, payload: WebhookPayload): Promise<WebhookDispatch> {
    if (this.stopping) throw new ConflictError("Server is shutting down");
    const workflow = this.requireWorkflow(target.targetId);
    if (!workflow.enabled) {
      throw new ConflictError(`Workflow "${workflow.id}" is disabled`);
    }
    if (this.policy.shouldCoalesce(target.token, null, target.coalesceSeconds)) {
      return { status: "coalesced", id: workflow.id };
    }
    const run = this.createRun(workflow, {
      triggerKind: "webhook",
      input: frameUntrustedPayload(payload.body),
      headers: sanitizeWebhookHeaders(payload.headers),
      subject: subjectOf(payload.body),
    });
    this.persistRun(run, { lastRunAt: run.createdAt });
    return { status: "started", id: run.id };
  }

  recoverOnStartup(): void {
    if (this.stopping) return;
    for (const workflow of this.store.listWorkflows()) {
      this.guard(workflow, () => this.dropSurplusTimedRuns(workflow));
    }
    const runs = this.store
      .listWorkflowRuns({ activeOnly: true })
      .sort((left, right) => compareText(left.createdAt, right.createdAt));
    for (const run of runs) {
      runGuarded(this.logger, "workflow run could not be recovered", { runId: run.id }, () =>
        this.runner.recoverRun(run),
      );
    }
    this.fireDueWorkflows();
  }

  startTimers(): void {
    if (this.stopping || this.tickTimer !== null) return;
    const timer = setInterval(
      () => runGuarded(this.logger, "workflow tick failed", {}, () => this.fireDueWorkflows()),
      this.tickIntervalMs,
    );
    timer.unref?.();
    this.tickTimer = timer;
    for (const workflow of this.store.listWorkflows()) {
      this.guard(workflow, () => this.runner.pumpQueued(workflow.id));
    }
  }

  async shutdown(): Promise<void> {
    this.stopping = true;
    if (this.tickTimer !== null) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
    await this.runner.shutdown();
  }

  private fireDueWorkflows(): void {
    if (this.stopping) return;
    const now = new Date(this.clock());
    for (const workflow of this.store.listWorkflows()) {
      if (!workflow.enabled || workflow.nextRunAt === null) continue;
      if (!isDue(workflow.nextRunAt, now)) continue;
      this.guard(workflow, () => this.fireWorkflow(workflow, now));
    }
  }

  private guard(workflow: WorkflowDefinition, work: () => void): void {
    runGuarded(this.logger, "workflow could not be fired", { workflowId: workflow.id }, work);
  }

  /** Earlier versions queued a run for every slot of a stuck workflow. */
  private dropSurplusTimedRuns(workflow: WorkflowDefinition): void {
    const cancelled = this.unitOfWork.run((tx) =>
      cancelWaitingTimedRuns(tx, workflow.id, workflow.enabled ? 1 : 0, this.clock()),
    );
    if (cancelled === 0) return;
    this.logger.info("cancelled waiting timed runs", { workflowId: workflow.id, cancelled });
  }

  private fireWorkflow(workflow: WorkflowDefinition, now: Date): void {
    const trigger = findTimedTrigger(workflow);
    if (trigger === undefined) return;
    const nextRunAt = nextRunAtFor(workflow, now);
    const active = this.store.listWorkflowRuns({ workflowId: workflow.id, activeOnly: true });
    const waiting = waitingTimedRuns(active)[0];
    if (waiting !== undefined) {
      this.unitOfWork.run((tx) => this.saveTimes(tx, workflow.id, { nextRunAt }));
      if (!this.skipping.has(workflow.id)) {
        this.logger.info("timed runs are skipped while one still waits to start", {
          workflowId: workflow.id,
          waitingRunId: waiting.id,
        });
      }
      this.skipping.add(workflow.id);
      return;
    }
    const run = this.createRun(workflow, {
      triggerKind: trigger.kind,
      input: "",
      subject: "Scheduled run",
    });
    this.persistRun(run, { nextRunAt, lastRunAt: now.toISOString() });
    this.skipping.delete(workflow.id);
  }

  private createRun(
    workflow: WorkflowDefinition,
    options: {
      triggerKind: WorkflowRun["triggerKind"];
      input: string;
      headers?: Record<string, string>;
      subject: string | null;
    },
  ): WorkflowRun {
    const active = this.store.listWorkflowRuns({ workflowId: workflow.id, activeOnly: true });
    return createWorkflowRun(workflow, {
      ...options,
      busy: active.filter((run) => run.status !== "queued").length,
      id: this.newId(),
      createdAt: this.clock(),
    });
  }

  /** Stores the run and the workflow's new times together, so a failed write keeps the slot. */
  private persistRun(run: WorkflowRun, times: WorkflowTimes): void {
    this.unitOfWork.run((tx) => {
      tx.putWorkflowRun(run);
      emitRun(tx, run);
      this.saveTimes(tx, run.workflowId, times);
    });
    if (run.status === "running") this.runner.start(run.id);
  }

  private saveTimes(tx: StoreWriter, workflowId: string, times: WorkflowTimes): void {
    const current = tx.getWorkflow(workflowId);
    if (current === null) return;
    const updated: WorkflowDefinition = { ...current, ...times, updatedAt: this.clock() };
    tx.putWorkflow(updated);
    emitWorkflow(tx, updated);
  }

  private requireWorkflow(id: string): WorkflowDefinition {
    const workflow = this.store.getWorkflow(id);
    if (workflow === null) throw new NotFoundError("Workflow", id);
    return workflow;
  }

  private requireRun(id: string): WorkflowRun {
    const run = this.store.getWorkflowRun(id);
    if (run === null) throw new NotFoundError("Workflow run", id);
    return run;
  }
}

/** A webhook trigger with an empty token gets a fresh 24-byte hex one. */
function fillWebhookToken(trigger: WorkflowTriggerInput): WorkflowTriggerInput {
  if (trigger.kind !== "webhook" || (trigger.token ?? "").trim() !== "") return trigger;
  return { ...trigger, token: randomBytes(24).toString("hex") };
}

function timedTriggersEqual(
  left: readonly WorkflowTrigger[],
  right: readonly WorkflowTrigger[],
): boolean {
  const timedLeft = left.filter((entry) => entry.kind === "interval" || entry.kind === "daily");
  const timedRight = right.filter((entry) => entry.kind === "interval" || entry.kind === "daily");
  return JSON.stringify(timedLeft) === JSON.stringify(timedRight);
}
