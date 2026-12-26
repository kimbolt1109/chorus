import { randomBytes } from "node:crypto";

import {
  ConflictError,
  NotFoundError,
  ScheduleDeliverySchema,
  ScheduledTaskSchema,
  type RpcParams,
  type ScheduleDelivery,
  type ScheduleSpec,
  type ScheduleSpecInput,
  type ScheduledTask,
  type Thread,
} from "@chorus/core";

import type { Store } from "@/domain/persistence/store.js";
import type { UnitOfWork } from "@/domain/streams/unitOfWork.js";
import type { ThreadServicePort } from "@/domain/threads/threadPorts.js";
import { runGuarded } from "@/lib/guarded.js";
import { getLogger, type Logger } from "@/lib/logger.js";

import { emitDelivery, emitSchedule, emitScheduleRemoved } from "./automationEvents.js";
import type {
  ScheduleServicePort,
  WebhookDispatch,
  WebhookPayload,
  WebhookTarget,
} from "./automationPorts.js";
import { computeNextRunAt, isDue } from "./scheduleClock.js";
import {
  WebhookPolicy,
  assertNotHiddenCopy,
  frameUntrustedPayload,
  interpolateTemplate,
  sanitizeWebhookHeaders,
} from "./webhookPolicy.js";
import { describeError } from "./workflowSteps.js";

export const SCHEDULE_TICK_INTERVAL_MS = 15_000;
const ARCHIVED_TARGET_NOTE = "Target thread is archived";

export interface ScheduleServiceDeps {
  store: Store;
  unitOfWork: UnitOfWork;
  threads: ThreadServicePort;
  policy: WebhookPolicy;
  clock?: () => string;
  newId?: () => string;
  logger?: Logger;
  /** Timer loop period; the integration tests shrink it. */
  tickIntervalMs?: number;
}

/**
 * Owns scheduled tasks: interval, daily and local webhook schedules, the three destinations and
 * the delivery log. Every delivery is recorded before it starts, so a restart can explain itself.
 */
export class ScheduleService implements ScheduleServicePort {
  private readonly store: Store;
  private readonly unitOfWork: UnitOfWork;
  private readonly threads: ThreadServicePort;
  private readonly policy: WebhookPolicy;
  private readonly clock: () => string;
  private readonly newId: () => string;
  private readonly logger: Logger;
  private readonly tickIntervalMs: number;
  private readonly inFlight = new Set<Promise<unknown>>();
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private stopping = false;

  constructor(deps: ScheduleServiceDeps) {
    this.store = deps.store;
    this.unitOfWork = deps.unitOfWork;
    this.threads = deps.threads;
    this.policy = deps.policy;
    this.clock = deps.clock ?? (() => new Date().toISOString());
    this.newId = deps.newId ?? (() => crypto.randomUUID());
    this.logger = deps.logger ?? getLogger("automation.schedules");
    this.tickIntervalMs = deps.tickIntervalMs ?? SCHEDULE_TICK_INTERVAL_MS;
  }

  list(): ScheduledTask[] {
    return this.store.listScheduledTasks();
  }

  async save(params: RpcParams<"schedules.save">): Promise<ScheduledTask> {
    const input = params.task;
    if (this.store.getProject(input.projectId) === null) {
      throw new NotFoundError("Project", input.projectId);
    }
    assertNotHiddenCopy(input.schedule);
    const existing = input.id === undefined ? null : this.store.getScheduledTask(input.id);
    const now = this.clock();
    const targetThreadId =
      input.destination === "new_thread"
        ? null
        : input.targetThreadId === undefined
          ? (existing?.targetThreadId ?? null)
          : input.targetThreadId;
    const base = ScheduledTaskSchema.parse({
      id: existing?.id ?? input.id ?? this.newId(),
      name: input.name,
      projectId: input.projectId,
      prompt: input.prompt,
      modelRef: input.modelRef,
      mode: input.mode,
      schedule: fillScheduleWebhookToken(input.schedule),
      destination: input.destination,
      targetThreadId,
      enabled: input.enabled,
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
      schedulesEqual(existing.schedule, base.schedule);
    const task: ScheduledTask = {
      ...base,
      nextRunAt: keepNextRunAt ? existing.nextRunAt : nextSlot(base, new Date(now)),
    };
    this.unitOfWork.run((tx) => {
      tx.putScheduledTask(task);
      emitSchedule(tx, task);
    });
    return task;
  }

  async remove(params: RpcParams<"schedules.delete">): Promise<{ ok: true }> {
    const task = this.requireTask(params.taskId);
    this.unitOfWork.run((tx) => {
      tx.deleteScheduledTask(task.id);
      emitScheduleRemoved(tx, task.id);
    });
    return { ok: true };
  }

  async runNow(params: RpcParams<"schedules.runNow">): Promise<ScheduleDelivery> {
    if (this.stopping) throw new ConflictError("Server is shutting down");
    const task = this.requireTask(params.taskId);
    const delivery = await this.trackDelivery(this.deliver(task, "manual", null));
    if (delivery.status === "started") {
      this.saveLastRunAt(task.id, this.clock());
    }
    return delivery;
  }

  deliveries(params: RpcParams<"schedules.deliveries">): ScheduleDelivery[] {
    return this.store.listScheduleDeliveries({
      ...(params.taskId === undefined ? {} : { taskId: params.taskId }),
      limit: params.limit ?? 50,
    });
  }

  findWebhookTarget(token: string): WebhookTarget | null {
    for (const task of this.store.listScheduledTasks()) {
      if (!task.enabled || task.schedule.kind !== "webhook") continue;
      if (task.schedule.token !== token) continue;
      return {
        kind: "schedule",
        targetId: task.id,
        token: task.schedule.token,
        hmacSecret: task.schedule.hmacSecret,
        coalesceSeconds: task.schedule.coalesceSeconds,
        duplicateKeyHeader: task.schedule.duplicateKeyHeader,
      };
    }
    return null;
  }

  async triggerByWebhook(target: WebhookTarget, payload: WebhookPayload): Promise<WebhookDispatch> {
    if (this.stopping) throw new ConflictError("Server is shutting down");
    const task = this.requireTask(target.targetId);
    if (!task.enabled) {
      throw new ConflictError(`Scheduled task "${task.id}" is disabled`);
    }
    const duplicateKey =
      target.duplicateKeyHeader === null
        ? null
        : (payload.headers[target.duplicateKeyHeader.toLowerCase()] ?? null);
    if (this.policy.shouldCoalesce(target.token, duplicateKey, target.coalesceSeconds)) {
      const coalesced = this.record(
        task,
        "webhook",
        "coalesced",
        null,
        null,
        "Duplicate webhook inside the coalesce window",
      );
      return { status: "coalesced", id: coalesced.id };
    }
    const delivery = await this.trackDelivery(this.deliver(task, "webhook", payload));
    if (delivery.status === "started") {
      this.saveLastRunAt(task.id, this.clock());
    }
    return { status: delivery.status, id: delivery.id };
  }

  recoverOnStartup(): void {
    if (this.stopping) return;
    const now = new Date(this.clock());
    this.fireDueTasks(now, "catchup");
  }

  startTimers(): void {
    if (this.stopping || this.tickTimer !== null) return;
    const tick = (): void => this.fireDueTasks(new Date(this.clock()), "timer");
    const timer = setInterval(
      () => runGuarded(this.logger, "schedule tick failed", {}, tick),
      this.tickIntervalMs,
    );
    timer.unref?.();
    this.tickTimer = timer;
  }

  async shutdown(): Promise<void> {
    this.stopping = true;
    if (this.tickTimer !== null) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
    await Promise.allSettled([...this.inFlight]);
  }

  /** One schedule that cannot be saved keeps its slot for the next tick and stops no other. */
  private fireDueTasks(now: Date, triggerKind: "timer" | "catchup"): void {
    if (this.stopping) return;
    for (const task of this.store.listScheduledTasks()) {
      if (!task.enabled || task.schedule.kind === "webhook") continue;
      runGuarded(this.logger, "schedule could not be fired", { taskId: task.id }, () =>
        this.fireIfDue(task, now, triggerKind),
      );
    }
  }

  private fireIfDue(task: ScheduledTask, now: Date, triggerKind: "timer" | "catchup"): void {
    if (task.nextRunAt === null) {
      this.saveTimes(task, { nextRunAt: nextSlot(task, now), lastRunAt: task.lastRunAt });
      return;
    }
    if (!isDue(task.nextRunAt, now)) return;
    this.saveTimes(task, { nextRunAt: nextSlot(task, now), lastRunAt: now.toISOString() });
    this.trackDelivery(this.deliver(task, triggerKind, null)).catch((error: unknown) => {
      this.logger.error("scheduled delivery failed", { taskId: task.id, triggerKind, error });
    });
  }

  /** Lets shutdown wait for the delivery; its error stays with the caller. */
  private trackDelivery<T>(delivery: Promise<T>): Promise<T> {
    const settled = delivery
      .then(
        () => undefined,
        () => undefined,
      )
      .finally(() => this.inFlight.delete(settled));
    this.inFlight.add(settled);
    return delivery;
  }

  /** Runs the task's destination once and records the delivery whatever happens. */
  private async deliver(
    task: ScheduledTask,
    triggerKind: ScheduleDelivery["triggerKind"],
    payload: WebhookPayload | null,
  ): Promise<ScheduleDelivery> {
    if (!task.enabled) {
      return this.record(task, triggerKind, "skipped", null, null, "Task is disabled");
    }
    const project = this.store.getProject(task.projectId);
    if (project === null) {
      const note = `Project "${task.projectId}" was not found`;
      return this.record(task, triggerKind, "failed", null, null, note);
    }
    const prompt = payload === null ? task.prompt : this.webhookPrompt(task, payload);
    try {
      if (task.destination === "new_thread") {
        const thread = await this.createThread(task);
        const { runId } = await this.threads.send({
          threadId: thread.id,
          text: prompt,
          attachments: [],
          delivery: "queue",
        });
        return this.record(task, triggerKind, "started", thread.id, runId, null);
      }
      const target = await this.resolveTarget(task);
      if (target.archived) {
        return this.record(task, triggerKind, "skipped", target.id, null, ARCHIVED_TARGET_NOTE);
      }
      const { runId } = await this.threads.send(
        {
          threadId: target.id,
          text: prompt,
          attachments: [],
          delivery: "queue",
        },
        task.destination === "fresh_session" ? { freshSession: true } : undefined,
      );
      return this.record(task, triggerKind, "started", target.id, runId, null);
    } catch (error) {
      return this.record(task, triggerKind, "failed", null, null, describeError(error));
    }
  }

  /** The webhook prompt, with its untrusted body framed and its headers available as data. */
  private webhookPrompt(task: ScheduledTask, payload: WebhookPayload): string {
    const framed = frameUntrustedPayload(payload.body);
    return interpolateTemplate(task.prompt, {
      input: framed,
      prevOutput: null,
      stepOutputs: {},
      headers: sanitizeWebhookHeaders(payload.headers),
      body: framed,
    });
  }

  /** The thread a `continue_thread` or `fresh_session` task works in, created on first use. */
  private async resolveTarget(task: ScheduledTask): Promise<Thread> {
    const current = task.targetThreadId === null ? null : this.store.getThread(task.targetThreadId);
    if (current !== null) return current;
    const thread = await this.createThread(task);
    this.setTargetThread(task.id, thread.id);
    return thread;
  }

  /** Records the thread the task now works in, leaving its run times alone. */
  private setTargetThread(taskId: string, threadId: string): void {
    this.unitOfWork.run((tx) => {
      const current = tx.getScheduledTask(taskId);
      if (current === null || current.targetThreadId === threadId) return;
      const next: ScheduledTask = {
        ...current,
        targetThreadId: threadId,
        updatedAt: this.clock(),
      };
      tx.putScheduledTask(next);
      emitSchedule(tx, next);
    });
  }

  private createThread(task: ScheduledTask): Promise<Thread> {
    return this.threads.create({
      projectId: task.projectId,
      profileId: task.modelRef.profileId,
      model: {
        model: task.modelRef.model,
        ...(task.modelRef.effort === undefined ? {} : { effort: task.modelRef.effort }),
      },
      mode: task.mode,
      title: task.name,
      worktree: null,
    });
  }

  private saveLastRunAt(taskId: string, lastRunAt: string): void {
    this.unitOfWork.run((tx) => {
      const current = tx.getScheduledTask(taskId);
      if (current === null) return;
      const next: ScheduledTask = {
        ...current,
        lastRunAt,
        updatedAt: this.clock(),
      };
      tx.putScheduledTask(next);
      emitSchedule(tx, next);
    });
  }

  private saveTimes(
    task: ScheduledTask,
    times: { lastRunAt: string | null; nextRunAt: string | null },
  ): void {
    this.unitOfWork.run((tx) => {
      const current = tx.getScheduledTask(task.id);
      if (current === null) return;
      const next: ScheduledTask = {
        ...current,
        lastRunAt: times.lastRunAt,
        nextRunAt: times.nextRunAt,
        updatedAt: this.clock(),
      };
      tx.putScheduledTask(next);
      emitSchedule(tx, next);
    });
  }

  private record(
    task: ScheduledTask,
    triggerKind: ScheduleDelivery["triggerKind"],
    status: ScheduleDelivery["status"],
    threadId: string | null,
    runId: string | null,
    note: string | null,
  ): ScheduleDelivery {
    const delivery = ScheduleDeliverySchema.parse({
      id: this.newId(),
      taskId: task.id,
      triggerKind,
      status,
      threadId,
      runId,
      note,
      at: this.clock(),
    });
    this.unitOfWork.run((tx) => {
      tx.putScheduleDelivery(delivery);
      emitDelivery(tx, delivery);
    });
    return delivery;
  }

  private requireTask(id: string): ScheduledTask {
    const task = this.store.getScheduledTask(id);
    if (task === null) throw new NotFoundError("Scheduled task", id);
    return task;
  }
}

/** The next interval or daily slot strictly after `now`; a webhook or disabled task has none. */
function nextSlot(task: ScheduledTask, now: Date): string | null {
  if (!task.enabled) return null;
  if (task.schedule.kind === "webhook") return null;
  return computeNextRunAt(task.schedule, now);
}

function fillScheduleWebhookToken(schedule: ScheduleSpecInput): ScheduleSpecInput {
  if (schedule.kind !== "webhook" || (schedule.token ?? "").trim() !== "") return schedule;
  return { ...schedule, token: randomBytes(24).toString("hex") };
}

function schedulesEqual(left: ScheduleSpec, right: ScheduleSpec): boolean {
  if (left.kind !== right.kind) return false;
  if (left.kind === "interval" && right.kind === "interval") {
    return left.everyMinutes === right.everyMinutes;
  }
  if (left.kind === "daily" && right.kind === "daily") {
    return left.time === right.time;
  }
  return left.kind === "webhook";
}
