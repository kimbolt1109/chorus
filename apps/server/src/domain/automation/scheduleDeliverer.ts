import {
  ScheduleDeliverySchema,
  type ScheduleDelivery,
  type ScheduledTask,
  type Thread,
} from "@chorus/core";

import type { Store, StoreWriter } from "@/domain/persistence/store.js";
import type { UnitOfWork } from "@/domain/streams/unitOfWork.js";
import type { ThreadServicePort } from "@/domain/threads/threadPorts.js";

import { emitDelivery, emitSchedule } from "./automationEvents.js";
import type { WebhookPayload } from "./automationPorts.js";
import type { ScheduledSession, ScheduledSessions } from "./scheduledSessions.js";
import {
  frameUntrustedPayload,
  interpolateTemplate,
  sanitizeWebhookHeaders,
} from "./webhookPolicy.js";
import { describeError } from "./workflowSteps.js";

const ARCHIVED_TARGET_NOTE = "Target thread is archived";

export type TimedTriggerKind = Extract<ScheduleDelivery["triggerKind"], "timer" | "catchup">;
type TaskPatch = Partial<Pick<ScheduledTask, "lastRunAt" | "nextRunAt" | "targetThreadId">>;

export interface ScheduleDelivererDeps {
  store: Store;
  unitOfWork: UnitOfWork;
  threads: ThreadServicePort;
  sessions: ScheduledSessions;
  clock: () => string;
  newId: () => string;
}

/** Sends a scheduled task's prompt to its thread and keeps the task's row and delivery log. */
export class ScheduleDeliverer {
  private readonly store: Store;
  private readonly unitOfWork: UnitOfWork;
  private readonly threads: ThreadServicePort;
  private readonly sessions: ScheduledSessions;
  private readonly clock: () => string;
  private readonly newId: () => string;

  constructor(deps: ScheduleDelivererDeps) {
    this.store = deps.store;
    this.unitOfWork = deps.unitOfWork;
    this.threads = deps.threads;
    this.sessions = deps.sessions;
    this.clock = deps.clock;
    this.newId = deps.newId;
  }

  /**
   * Sends the task's prompt once and records the delivery whatever happens. With `deliveryId` the
   * result takes the place of the one logged under that id.
   */
  async deliver(
    task: ScheduledTask,
    triggerKind: ScheduleDelivery["triggerKind"],
    payload: WebhookPayload | null,
    deliveryId: string = this.newId(),
  ): Promise<ScheduleDelivery> {
    const session = this.sessions.begin(task.id, ...this.sessionOf(task));
    try {
      return await this.sendPrompt(task, triggerKind, payload, session, deliveryId);
    } finally {
      if (session.runId === null) this.sessions.drop(session);
    }
  }

  private async sendPrompt(
    task: ScheduledTask,
    triggerKind: ScheduleDelivery["triggerKind"],
    payload: WebhookPayload | null,
    session: ScheduledSession,
    deliveryId: string,
  ): Promise<ScheduleDelivery> {
    const log = (
      status: ScheduleDelivery["status"],
      threadId: string | null,
      runId: string | null,
      note: string | null,
    ): ScheduleDelivery =>
      this.record(task, triggerKind, status, threadId, runId, note, null, deliveryId);
    if (!task.enabled) {
      return log("skipped", null, null, "Task is disabled");
    }
    const project = this.store.getProject(task.projectId);
    if (project === null) {
      const note = `Project "${task.projectId}" was not found`;
      return log("failed", null, null, note);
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
        Object.assign(session, { threadId: thread.id, runId });
        return log("started", thread.id, runId, null);
      }
      const target = await this.resolveTarget(task);
      if (target.archived) {
        return log("skipped", target.id, null, ARCHIVED_TARGET_NOTE);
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
      Object.assign(session, { threadId: target.id, runId });
      return log("started", target.id, runId, null);
    } catch (error) {
      return log("failed", null, null, describeError(error));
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
    this.updateTask(task.id, { targetThreadId: thread.id });
    return thread;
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
      light: task.light,
      title: task.name,
      worktree: null,
    });
  }

  /** Changes only the named fields, on the row as it is now. */
  updateTask(taskId: string, patch: TaskPatch): void {
    this.unitOfWork.run((tx) => this.patchTask(tx, taskId, patch));
  }

  private patchTask(tx: StoreWriter, taskId: string, patch: TaskPatch): void {
    const current = tx.getScheduledTask(taskId);
    if (current === null) return;
    const next: ScheduledTask = { ...current, ...patch, updatedAt: this.clock() };
    tx.putScheduledTask(next);
    emitSchedule(tx, next);
  }

  /** Logs the slot as skipped and moves the task to `nextRunAt`, in one write. */
  skipSlot(
    task: ScheduledTask,
    triggerKind: TimedTriggerKind,
    note: string,
    nextRunAt: string | null,
    deliveryId?: string,
  ): ScheduleDelivery {
    const patch = { nextRunAt };
    return this.record(task, triggerKind, "skipped", null, null, note, patch, deliveryId);
  }

  record(
    task: ScheduledTask,
    triggerKind: ScheduleDelivery["triggerKind"],
    status: ScheduleDelivery["status"],
    threadId: string | null,
    runId: string | null,
    note: string | null,
    patch: TaskPatch | null = null,
    id: string = this.newId(),
  ): ScheduleDelivery {
    const delivery = ScheduleDeliverySchema.parse({
      id,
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
      if (patch !== null) this.patchTask(tx, task.id, patch);
    });
    return delivery;
  }

  /** The account a delivery of this task uses and the thread it goes to, null for a new one. */
  sessionOf(task: ScheduledTask): [profileId: string, threadId: string | null] {
    const target =
      task.destination === "new_thread" || task.targetThreadId === null
        ? null
        : this.store.getThread(task.targetThreadId);
    return [target?.profileId ?? task.modelRef.profileId, target?.id ?? null];
  }
}
