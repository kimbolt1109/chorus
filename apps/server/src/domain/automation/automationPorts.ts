import type {
  HumanQuestion,
  RpcParams,
  ScheduleDelivery,
  ScheduledTask,
  WorkflowDefinition,
  WorkflowRun,
} from "@chorus/core";

/** The raw body of a local hook plus its lower-cased headers; both are untrusted data. */
export interface WebhookPayload {
  body: string;
  headers: Record<string, string>;
}

/** What a webhook token names: one enabled workflow trigger or one scheduled task. */
export interface WebhookTarget {
  kind: "workflow" | "schedule";
  /** The workflow or scheduled task id. */
  targetId: string;
  /** The token that named it; the rate-limit and coalescing key. */
  token: string;
  hmacSecret: string | null;
  coalesceSeconds: number;
  /** A scheduled task's header that supplies the coalescing key; workflows coalesce on null. */
  duplicateKeyHeader: string | null;
}

export interface WebhookDispatch {
  /** The delivery status a schedule recorded; a workflow reports started or coalesced. */
  status: ScheduleDelivery["status"];
  /** The new workflow run id or schedule delivery id; a coalesced workflow reports its id. */
  id: string;
}

export interface WorkflowServicePort {
  list(params: RpcParams<"workflows.list">): WorkflowDefinition[];
  save(params: RpcParams<"workflows.save">): Promise<WorkflowDefinition>;
  remove(params: RpcParams<"workflows.delete">): Promise<{ ok: true }>;
  start(params: RpcParams<"workflows.start">): Promise<WorkflowRun>;
  resume(params: RpcParams<"workflows.resume">): Promise<WorkflowRun>;
  cancel(params: RpcParams<"workflows.cancel">): Promise<{ ok: true }>;
  answerQuestion(params: RpcParams<"humanQueue.answer">): Promise<HumanQuestion>;

  /** The workflow behind a webhook token, or null when none of its triggers answers it. */
  findWebhookTarget(token: string): WebhookTarget | null;
  /** Starts a run for the hook; `payload` only reaches the run as framed data. */
  triggerByWebhook(target: WebhookTarget, payload: WebhookPayload): Promise<WebhookDispatch>;

  /** Settles runs a restart interrupted and fires the schedules that were missed. */
  recoverOnStartup(): void;
  /** Starts the timer loop that fires due interval and daily triggers. */
  startTimers(): void;
  /** Clears every timer and waits for the runs still executing. */
  shutdown(): Promise<void>;
}

export interface ScheduleServicePort {
  list(params: RpcParams<"schedules.list">): ScheduledTask[];
  save(params: RpcParams<"schedules.save">): Promise<ScheduledTask>;
  remove(params: RpcParams<"schedules.delete">): Promise<{ ok: true }>;
  runNow(params: RpcParams<"schedules.runNow">): Promise<ScheduleDelivery>;
  deliveries(params: RpcParams<"schedules.deliveries">): ScheduleDelivery[];

  /** The scheduled task behind a webhook token, or null when it has no webhook schedule. */
  findWebhookTarget(token: string): WebhookTarget | null;
  triggerByWebhook(target: WebhookTarget, payload: WebhookPayload): Promise<WebhookDispatch>;

  /** Fires exactly one catch-up delivery per task whose slot was missed while offline. */
  recoverOnStartup(): void;
  /** Starts the timer loop that delivers due tasks. */
  startTimers(): void;
  /** Clears the timer loop; a delivery already in flight is not waited for. */
  shutdown(): Promise<void>;
}
