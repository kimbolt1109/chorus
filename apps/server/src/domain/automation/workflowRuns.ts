import {
  WorkflowRunSchema,
  type WorkflowDefinition,
  type WorkflowRun,
  type WorkflowRunStatus,
  type WorkflowStepState,
  type WorkflowTrigger,
} from "@chorus/core";

import { computeNextRunAt } from "./scheduleClock.js";

/** Run statuses a run never leaves; anything else can still be cancelled or recovered. */
export const TERMINAL_RUN_STATUSES: readonly WorkflowRunStatus[] = [
  "completed",
  "failed",
  "cancelled",
];

const TERMINAL_STEP_STATUSES = new Set<WorkflowStepState["status"]>([
  "completed",
  "failed",
  "cancelled",
]);

export type WebhookTrigger = Extract<WorkflowTrigger, { kind: "webhook" }>;
export type TimedTrigger = Extract<WorkflowTrigger, { kind: "interval" | "daily" }>;

/** A fresh step state for a run that has not touched the step yet. */
export function pendingStepState(stepId: string): WorkflowStepState {
  return {
    stepId,
    status: "pending",
    attempts: 0,
    threadId: null,
    questionId: null,
    output: null,
    nextRetryAt: null,
    failure: null,
    startedAt: null,
    endedAt: null,
  };
}

export function isTerminalStep(status: WorkflowStepState["status"]): boolean {
  return TERMINAL_STEP_STATUSES.has(status);
}

export function isTerminalRun(status: WorkflowRunStatus): boolean {
  return TERMINAL_RUN_STATUSES.includes(status);
}

/** Milliseconds left before a stored retry slot; 0 when it is due or unreadable. */
export function retryRemainingMs(nextRetryAt: string | null, now: string): number {
  if (nextRetryAt === null) return 0;
  const at = Date.parse(nextRetryAt);
  const current = Date.parse(now);
  if (!Number.isFinite(at) || !Number.isFinite(current)) return 0;
  return at - current;
}

export function compareText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

export interface NewRunOptions {
  triggerKind: WorkflowRun["triggerKind"];
  input: string;
  headers?: Record<string, string>;
  subject: string | null;
  /** A run that would exceed the workflow's cap is queued instead of started. */
  busy: number;
  id: string;
  createdAt: string;
}

export function findWebhookTrigger(
  workflow: WorkflowDefinition,
  token: string,
): WebhookTrigger | undefined {
  return workflow.triggers.find(
    (entry): entry is WebhookTrigger => entry.kind === "webhook" && entry.token === token,
  );
}

export function findTimedTrigger(workflow: WorkflowDefinition): TimedTrigger | undefined {
  return workflow.triggers.find(
    (entry): entry is TimedTrigger => entry.kind === "interval" || entry.kind === "daily",
  );
}

/** The earliest interval or daily slot strictly after `now`, or null when none is scheduled. */
export function nextRunAtFor(workflow: WorkflowDefinition, now: Date): string | null {
  if (!workflow.enabled) return null;
  let earliest: string | null = null;
  for (const trigger of workflow.triggers) {
    if (trigger.kind !== "interval" && trigger.kind !== "daily") continue;
    const next = computeNextRunAt(trigger, now);
    if (earliest === null || Date.parse(next) < Date.parse(earliest)) earliest = next;
  }
  return earliest;
}

/** A run of `workflow` from its first step, running when the cap allows and queued otherwise. */
export function createWorkflowRun(
  workflow: WorkflowDefinition,
  options: NewRunOptions,
): WorkflowRun {
  return WorkflowRunSchema.parse({
    id: options.id,
    workflowId: workflow.id,
    workflowName: workflow.name,
    projectId: workflow.projectId,
    status: options.busy >= workflow.concurrencyCap ? "queued" : "running",
    triggerKind: options.triggerKind,
    stepIndex: 0,
    stepStates: workflow.steps.map((step): WorkflowStepState => pendingStepState(step.id)),
    steps: workflow.steps,
    subject: options.subject,
    input: options.input,
    headers: options.headers ?? {},
    tags: [],
    failure: null,
    createdAt: options.createdAt,
    updatedAt: options.createdAt,
  });
}

/** A one-line label for the run list: the first non-empty line of a hook body. */
export function subjectOf(body: string): string | null {
  for (const line of body.split(/\r?\n/u)) {
    const cleaned = line.replace(/\p{Cc}/gu, " ").trim();
    if (cleaned !== "") return cleaned.slice(0, 120);
  }
  return null;
}
