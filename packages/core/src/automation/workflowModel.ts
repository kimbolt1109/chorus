import { z } from "zod";

import { ModelRefSchema } from "../provider/models.js";
import { PermissionModeSchema } from "../provider/permissionModes.js";
import { FailureSchema } from "../provider/turnItems.js";

const isoTime = z.string();

export const WorkflowTriggerSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("manual") }),
  z.object({ kind: z.literal("interval"), everyMinutes: z.number().int().min(1).max(10_080) }),
  z.object({ kind: z.literal("daily"), time: z.string().regex(/^\d{2}:\d{2}$/) }),
  z.object({
    kind: z.literal("webhook"),
    token: z.string().min(16),
    hmacSecret: z.string().nullable().default(null),
    coalesceSeconds: z.number().int().min(0).max(3600).default(120),
  }),
]);
export type WorkflowTrigger = z.infer<typeof WorkflowTriggerSchema>;

export const WorkflowStepSchema = z.discriminatedUnion("kind", [
  z.object({
    id: z.string().min(1).max(60),
    title: z.string().min(1).max(120),
    kind: z.literal("agent"),
    modelRef: ModelRefSchema,
    mode: PermissionModeSchema,
    prompt: z.string().min(1).max(20_000),
    useWorktree: z.boolean().default(false),
  }),
  z.object({
    id: z.string().min(1).max(60),
    title: z.string().min(1).max(120),
    kind: z.literal("command"),
    command: z.string().min(1).max(4000),
    timeoutMs: z.number().int().min(1_000).max(3_600_000).default(300_000),
    /** Retry delays in minutes on failure; default [5, 20, 80]. */
    retryDelaysMinutes: z.array(z.number().int().min(0).max(1440)).max(5).default([5, 20, 80]),
  }),
  z.object({
    id: z.string().min(1).max(60),
    title: z.string().min(1).max(120),
    kind: z.literal("approval"),
    prompt: z.string().min(1).max(4000),
    questionKind: z.enum(["approval", "choice", "input"]).default("approval"),
    choices: z.array(z.string().min(1)).default(["Approve", "Reject"]),
    requireReason: z.boolean().default(false),
  }),
]);
export type WorkflowStep = z.infer<typeof WorkflowStepSchema>;

export const WorkflowDefinitionSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).max(120),
  description: z.string().max(1000).default(""),
  projectId: z.string().min(1),
  enabled: z.boolean(),
  steps: z.array(WorkflowStepSchema).min(1).max(25),
  triggers: z.array(WorkflowTriggerSchema).default([{ kind: "manual" }]),
  concurrencyCap: z.number().int().min(1).max(8).default(1),
  tags: z.array(z.string().min(1).max(40)).default([]),
  nextRunAt: isoTime.nullable().default(null),
  lastRunAt: isoTime.nullable().default(null),
  createdAt: isoTime,
  updatedAt: isoTime,
});
export type WorkflowDefinition = z.infer<typeof WorkflowDefinitionSchema>;

export const WorkflowStepStateSchema = z.object({
  stepId: z.string().min(1),
  status: z.enum([
    "pending",
    "running",
    "awaiting_human",
    "retrying",
    "paused",
    "completed",
    "failed",
    "cancelled",
  ]),
  attempts: z.number().int().nonnegative(),
  threadId: z.string().nullable(),
  questionId: z.string().nullable(),
  output: z.string().nullable(),
  nextRetryAt: isoTime.nullable(),
  failure: FailureSchema.nullable(),
  startedAt: isoTime.nullable(),
  endedAt: isoTime.nullable(),
});
export type WorkflowStepState = z.infer<typeof WorkflowStepStateSchema>;

export const WorkflowRunStatusSchema = z.enum([
  "queued",
  "running",
  "awaiting_human",
  "paused",
  "completed",
  "failed",
  "cancelled",
]);
export type WorkflowRunStatus = z.infer<typeof WorkflowRunStatusSchema>;

export const WorkflowRunSchema = z.object({
  id: z.string().min(1),
  workflowId: z.string().min(1),
  workflowName: z.string().min(1),
  projectId: z.string().min(1),
  status: WorkflowRunStatusSchema,
  triggerKind: z.enum(["manual", "interval", "daily", "webhook"]),
  stepIndex: z.number().int().nonnegative(),
  stepStates: z.array(WorkflowStepStateSchema),
  /** Optional subject label (e.g. PR/branch/input summary) and raw trigger payload. */
  subject: z.string().nullable().default(null),
  input: z.string().default(""),
  tags: z.array(z.string()).default([]),
  failure: FailureSchema.nullable(),
  createdAt: isoTime,
  updatedAt: isoTime,
});
export type WorkflowRun = z.infer<typeof WorkflowRunSchema>;

export const HumanQuestionSchema = z.object({
  id: z.string().min(1),
  workflowRunId: z.string().min(1),
  workflowId: z.string().min(1),
  workflowName: z.string().min(1),
  stepId: z.string().min(1),
  title: z.string().min(1),
  prompt: z.string().min(1),
  kind: z.enum(["approval", "choice", "input"]),
  choices: z.array(z.string()),
  requireReason: z.boolean(),
  status: z.enum(["open", "answered", "cancelled"]),
  answer: z.string().nullable(),
  reason: z.string().nullable(),
  createdAt: isoTime,
  resolvedAt: isoTime.nullable(),
});
export type HumanQuestion = z.infer<typeof HumanQuestionSchema>;
