import { z } from "zod";

import { ModelRefSchema } from "../provider/models.js";
import { PermissionModeSchema } from "../provider/permissionModes.js";

const isoTime = z.string();

export const ScheduleSpecSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("interval"), everyMinutes: z.number().int().min(1).max(10_080) }),
  z.object({ kind: z.literal("daily"), time: z.string().regex(/^\d{2}:\d{2}$/) }),
  z.object({
    kind: z.literal("webhook"),
    token: z.string().min(16),
    hmacSecret: z.string().nullable().default(null),
    coalesceSeconds: z.number().int().min(0).max(3600).default(120),
    duplicateKeyHeader: z.string().nullable().default(null),
  }),
]);
export type ScheduleSpec = z.infer<typeof ScheduleSpecSchema>;

export const ScheduleDestinationSchema = z.enum(["new_thread", "continue_thread", "fresh_session"]);
export type ScheduleDestination = z.infer<typeof ScheduleDestinationSchema>;

export const ScheduledTaskSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).max(120),
  projectId: z.string().min(1),
  prompt: z.string().min(1).max(20_000),
  modelRef: ModelRefSchema,
  mode: PermissionModeSchema,
  schedule: ScheduleSpecSchema,
  destination: ScheduleDestinationSchema,
  targetThreadId: z.string().nullable(),
  enabled: z.boolean(),
  nextRunAt: isoTime.nullable(),
  lastRunAt: isoTime.nullable(),
  createdAt: isoTime,
  updatedAt: isoTime,
});
export type ScheduledTask = z.infer<typeof ScheduledTaskSchema>;

export const ScheduleDeliverySchema = z.object({
  id: z.string().min(1),
  taskId: z.string().min(1),
  triggerKind: z.enum(["timer", "manual", "webhook", "catchup"]),
  status: z.enum(["started", "coalesced", "skipped", "failed"]),
  threadId: z.string().nullable(),
  runId: z.string().nullable(),
  note: z.string().nullable(),
  at: isoTime,
});
export type ScheduleDelivery = z.infer<typeof ScheduleDeliverySchema>;
