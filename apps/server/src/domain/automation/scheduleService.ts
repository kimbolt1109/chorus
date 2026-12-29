import { randomBytes } from "node:crypto";

import {
  ConflictError,
  NotFoundError,
  ScheduledTaskSchema,
  type RpcParams,
  type ScheduleDelivery,
  type ScheduleSpec,
  type ScheduleSpecInput,
  type ScheduledTask,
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
import { lostDeliveries } from "./lostDeliveries.js";
import { computeNextRunAt, isDue } from "./scheduleClock.js";
import { ScheduleDeliverer, type TimedTriggerKind } from "./scheduleDeliverer.js";
import { ScheduledSessions } from "./scheduledSessions.js";
import { WebhookPolicy, assertNotHiddenCopy } from "./webhookPolicy.js";

export const SCHEDULE_TICK_INTERVAL_MS = 15_000;
const PREVIOUS_OPEN_NOTE = "The previous run has not finished";

/** A due slot, logged as skipped, that still starts if a session frees up before the next slot. */
interface HeldSlot {
  slot: string | null;
  until: string | null;
  triggerKind: TimedTriggerKind;
  deliveryId: string;
}

export interface ScheduleServiceDeps {
  store: Store;
  unitOfWork: UnitOfWork;
  threads: ThreadServicePort;
  policy: WebhookPolicy;
  /** How many sessions the account may have open at once. */
  sessionLimit: (profileId: string) => number;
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
  private readonly policy: WebhookPolicy;
  private readonly clock: () => string;
  private readonly newId: () => string;
  private readonly logger: Logger;
  private readonly tickIntervalMs: number;
  private readonly sessions: ScheduledSessions;
  private readonly deliverer: ScheduleDeliverer;
  private readonly held = new Map<string, HeldSlot>();
  private readonly inFlight = new Set<Promise<unknown>>();
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private stopping = false;

  constructor(deps: ScheduleServiceDeps) {
    this.store = deps.store;
    this.unitOfWork = deps.unitOfWork;
    this.policy = deps.policy;
    this.clock = deps.clock ?? (() => new Date().toISOString());
    this.newId = deps.newId ?? (() => crypto.randomUUID());
    this.logger = deps.logger ?? getLogger("automation.schedules");
    this.tickIntervalMs = deps.tickIntervalMs ?? SCHEDULE_TICK_INTERVAL_MS;
    this.sessions = new ScheduledSessions({
      runStatus: (runId) => deps.store.getRun(runId)?.status ?? null,
      limitFor: deps.sessionLimit,
    });
    this.deliverer = new ScheduleDeliverer({
      store: deps.store,
      unitOfWork: deps.unitOfWork,
      threads: deps.threads,
      sessions: this.sessions,
      clock: this.clock,
      newId: this.newId,
    });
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
      light: input.light ?? existing?.light,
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
    this.held.delete(task.id);
    return { ok: true };
  }

  async runNow(params: RpcParams<"schedules.runNow">): Promise<ScheduleDelivery> {
    if (this.stopping) throw new ConflictError("Server is shutting down");
    const task = this.requireTask(params.taskId);
    const delivery = await this.trackDelivery(this.deliverer.deliver(task, "manual", null));
    if (delivery.status === "started") {
      this.deliverer.updateTask(task.id, { lastRunAt: this.clock() });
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
      const coalesced = this.deliverer.record(
        task,
        "webhook",
        "coalesced",
        null,
        null,
        "Duplicate webhook inside the coalesce window",
      );
      return { status: "coalesced", id: coalesced.id };
    }
    const delivery = await this.trackDelivery(this.deliverer.deliver(task, "webhook", payload));
    if (delivery.status === "started") {
      this.deliverer.updateTask(task.id, { lastRunAt: this.clock() });
    }
    return { status: delivery.status, id: delivery.id };
  }

  recoverOnStartup(): void {
    if (this.stopping) return;
    for (const task of this.store.listScheduledTasks()) {
      runGuarded(this.logger, "schedule log could not be settled", { taskId: task.id }, () =>
        this.failLostDeliveries(task.id),
      );
    }
    this.fireDueTasks(new Date(this.clock()), "catchup");
  }

  private failLostDeliveries(taskId: string): void {
    const lost = lostDeliveries(this.store, taskId);
    if (lost.length === 0) return;
    this.unitOfWork.run((tx) => {
      for (const delivery of lost) {
        tx.putScheduleDelivery(delivery);
        emitDelivery(tx, delivery);
      }
    });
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
  private fireDueTasks(now: Date, triggerKind: TimedTriggerKind): void {
    if (this.stopping) return;
    for (const task of this.store.listScheduledTasks()) {
      if (!task.enabled || task.schedule.kind === "webhook") continue;
      runGuarded(this.logger, "schedule could not be fired", { taskId: task.id }, () =>
        this.fireIfDue(task, now, triggerKind),
      );
    }
  }

  private fireIfDue(task: ScheduledTask, now: Date, triggerKind: TimedTriggerKind): void {
    if (task.nextRunAt === null) {
      this.deliverer.updateTask(task.id, { nextRunAt: nextSlot(task, now) });
      return;
    }
    if (!isDue(task.nextRunAt, now)) return;
    const held = this.held.get(task.id);
    const stillHeld = held?.slot === task.nextRunAt ? held : undefined;
    if (this.sessions.isTaskOpen(task.id)) {
      this.deliverer.skipSlot(
        task,
        stillHeld?.triggerKind ?? triggerKind,
        PREVIOUS_OPEN_NOTE,
        nextSlot(task, now),
        stillHeld?.deliveryId,
      );
      return;
    }
    const limit = this.sessions.limitReached(...this.deliverer.sessionOf(task));
    if (limit !== null) {
      this.hold(task, now, stillHeld ?? null, triggerKind, limit);
      return;
    }
    this.held.delete(task.id);
    this.deliverer.updateTask(task.id, {
      nextRunAt: nextSlot(task, now),
      lastRunAt: now.toISOString(),
    });
    this.trackDelivery(
      this.deliverer.deliver(
        task,
        stillHeld?.triggerKind ?? triggerKind,
        null,
        stillHeld?.deliveryId,
      ),
    ).catch((error: unknown) => {
      this.logger.error("scheduled delivery failed", { taskId: task.id, triggerKind, error });
    });
  }

  /**
   * Logs a due slot as skipped, with the reason, and keeps it in case the account gets a free
   * session before the task's next slot: otherwise the third of three schedules at 09:00 would
   * never run. A next slot that comes first takes its place.
   */
  private hold(
    task: ScheduledTask,
    now: Date,
    held: HeldSlot | null,
    triggerKind: TimedTriggerKind,
    limit: number,
  ): void {
    if (held !== null && (held.until === null || !isDue(held.until, now))) return;
    const slot = held === null ? task.nextRunAt : held.until;
    const { id } = this.deliverer.skipSlot(task, triggerKind, accountFullNote(limit), slot);
    this.held.set(task.id, { slot, until: nextSlot(task, now), triggerKind, deliveryId: id });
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

  private requireTask(id: string): ScheduledTask {
    const task = this.store.getScheduledTask(id);
    if (task === null) throw new NotFoundError("Scheduled task", id);
    return task;
  }
}

function accountFullNote(limit: number): string {
  return `This account already has ${limit} scheduled ${limit === 1 ? "session" : "sessions"} open`;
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
