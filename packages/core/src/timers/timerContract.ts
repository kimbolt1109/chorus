import { z } from "zod";

/** A timed message (the Orca Timer features): text sent to one or more targets at a moment. */
export const TimerStateSchema = z.enum(["scheduled", "sent", "partial", "cancelled", "failed"]);
export type TimerState = z.infer<typeof TimerStateSchema>;

export const TimerTargetKindSchema = z.enum([
  "thread", // a Chorus thread: the text is sent as a turn
  "team", // a team run's chat
  "chorus_terminal", // a terminal in the Inspector
  "orca_terminal", // a terminal managed by the Orca app
  "console", // any other visible Windows console
]);
export type TimerTargetKind = z.infer<typeof TimerTargetKindSchema>;

export const TimerTargetSchema = z.object({
  /** Stable id used when creating a timer. */
  handle: z.string().min(1),
  kind: TimerTargetKindSchema,
  title: z.string(),
  project: z.string().nullable(),
  /** A branch, an agent name or a short preview, when known. */
  detail: z.string().nullable(),
  connected: z.boolean(),
  /** The console a `chorus timer` command was started from. */
  isCurrent: z.boolean(),
});
export type TimerTarget = z.infer<typeof TimerTargetSchema>;

export const TimerTriggerSchema = z.discriminatedUnion("type", [
  /** A clock time today, 24-hour "HH:mm". A time already past means tomorrow. */
  z.object({ type: z.literal("at"), time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/) }),
  /** A delay from now, at most seven days. */
  z.object({ type: z.literal("in"), delayMs: z.number().int().min(1_000).max(604_800_000) }),
  /** When this provider profile's busiest limit next resets. */
  z.object({ type: z.literal("limit_reset"), profileId: z.string().min(1) }),
]);
export type TimerTrigger = z.infer<typeof TimerTriggerSchema>;

export const TimerDeliverySchema = z.object({
  handle: z.string(),
  status: z.enum(["sent", "failed"]),
  error: z.string().nullable(),
});
export type TimerDelivery = z.infer<typeof TimerDeliverySchema>;

export const TimerSchema = z.object({
  id: z.string().min(1),
  message: z.string().min(1),
  targets: z.array(z.string().min(1)).min(1),
  trigger: TimerTriggerSchema,
  state: TimerStateSchema,
  /** When it will fire. Null while a limit's reset time is not known yet. */
  fireAt: z.string().nullable(),
  createdAt: z.string(),
  deliveredAt: z.string().nullable(),
  deliveries: z.array(TimerDeliverySchema),
  error: z.string().nullable(),
});
export type Timer = z.infer<typeof TimerSchema>;

export const TimerDraftSchema = z.object({
  message: z.string().min(1).max(20_000),
  targets: z.array(z.string().min(1)).min(1).max(20),
  trigger: TimerTriggerSchema,
});
export type TimerDraft = z.infer<typeof TimerDraftSchema>;

/**
 * The timer RPC methods, as [params, result] schema pairs. `protocol/rpc.ts` registers them under
 * these names when the server handlers exist.
 */
export const TimerRpc = {
  "timers.list": [z.object({}), z.object({ timers: z.array(TimerSchema) })],
  "timers.create": [TimerDraftSchema, TimerSchema],
  "timers.sendNow": [TimerDraftSchema.pick({ message: true, targets: true }), TimerSchema],
  "timers.retry": [z.object({ id: z.string() }), TimerSchema],
  "timers.cancel": [z.object({ id: z.string() }), TimerSchema],
  "timers.cancelAll": [z.object({}), z.object({ cancelled: z.number().int().nonnegative() })],
  "timers.targets": [z.object({}), z.object({ targets: z.array(TimerTargetSchema) })],
  "timers.focusTarget": [z.object({ handle: z.string() }), z.object({})],
} as const;
