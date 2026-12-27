import { z } from "zod";

import { UsageSnapshotSchema } from "./profiles.js";
import { FailureSchema, TokenUsageSchema, TurnItemSchema } from "./turnItems.js";

/** One choice offered on an approval. `id` is the provider's native option id, passed back unchanged. */
export const RequestOptionSchema = z.object({
  id: z.string().min(1),
  label: z.string(),
  kind: z.enum(["allow_once", "allow_always", "reject_once", "reject_always"]),
});
export type RequestOption = z.infer<typeof RequestOptionSchema>;

/** Something the agent is waiting on the user for. Every request can be declined. */
export const RuntimeRequestSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("approval"),
    /** Adapter-scoped id used to answer; unique within the session. */
    id: z.string().min(1),
    subject: z.enum(["command", "file_change", "tool", "plan_exit", "other"]),
    title: z.string(),
    /** Command text, file path list, or tool input preview. */
    detail: z.string(),
    /** Which shell reads the command, when the provider says so; they quote differently. */
    shell: z.enum(["posix", "powershell"]).optional(),
    /** The folder the command runs in, when that is not the session's own. */
    cwd: z.string().optional(),
    /** Why the agent asks, in its own words: plain text on one line, not to be trusted. */
    reason: z.string().optional(),
    /** The command asks to run without the sandbox that holds the agent's other commands. */
    leavesSandbox: z.boolean().optional(),
    /** Unified diff when the provider supplies one. */
    diff: z.string().optional(),
    options: z.array(RequestOptionSchema).min(1),
    /** ISO-8601. */
    openedAt: z.string(),
  }),
  z.object({
    kind: z.literal("question"),
    id: z.string().min(1),
    title: z.string(),
    questions: z.array(
      z.object({
        id: z.string().min(1),
        prompt: z.string(),
        choices: z.array(z.string()),
        multiSelect: z.boolean(),
        allowFreeText: z.boolean(),
      }),
    ),
    openedAt: z.string(),
  }),
]);
export type RuntimeRequest = z.infer<typeof RuntimeRequestSchema>;

export const RequestDecisionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("option"), optionId: z.string().min(1), note: z.string().optional() }),
  /** Answers keyed by question id; multi-select answers are joined with ", ". */
  z.object({ type: z.literal("answers"), answers: z.record(z.string(), z.string()) }),
  z.object({ type: z.literal("decline"), note: z.string().optional() }),
]);
export type RequestDecision = z.infer<typeof RequestDecisionSchema>;

export const SessionStatusSchema = z.enum(["starting", "ready", "running", "stopped", "error"]);
export type SessionStatus = z.infer<typeof SessionStatusSchema>;

/**
 * What a provider session emits. Items are whole-entity snapshots (upsert by id), never deltas,
 * so dropping or coalescing an intermediate update is always safe.
 */
export const AdapterEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("session.updated"),
    status: SessionStatusSchema,
    nativeSessionId: z.string().optional(),
    /** Model the CLI reports it is actually running. */
    model: z.string().optional(),
    cliVersion: z.string().optional(),
    detail: z.string().optional(),
  }),
  z.object({
    type: z.literal("turn.started"),
    nativeTurnId: z.string().optional(),
    /** True when the CLI started this turn by itself, with no input from us. */
    unprompted: z.boolean().optional(),
  }),
  z.object({ type: z.literal("item.updated"), item: TurnItemSchema }),
  /** Live command output chunk; NOT persisted (goes to the output channel only). */
  z.object({ type: z.literal("output.delta"), itemId: z.string().min(1), text: z.string() }),
  z.object({ type: z.literal("request.opened"), request: RuntimeRequestSchema }),
  z.object({
    type: z.literal("request.resolved"),
    requestId: z.string().min(1),
    outcome: z.enum(["answered", "cancelled", "expired"]),
  }),
  z.object({ type: z.literal("tokens.updated"), tokens: TokenUsageSchema }),
  z.object({ type: z.literal("quota.updated"), usage: UsageSnapshotSchema }),
  /**
   * Every terminal path settles open items and requests before emitting this, except those of
   * background agents and programs while the session goes on.
   */
  z.object({
    type: z.literal("turn.terminal"),
    status: z.enum(["completed", "interrupted", "failed"]),
    failure: FailureSchema.optional(),
    tokens: TokenUsageSchema.optional(),
    /** False when the native session is unusable afterwards and must be reopened. */
    sessionReusable: z.boolean(),
  }),
  /** Work that outlives a turn (subagents, tasks, programs). count 0 means fully idle. */
  z.object({
    type: z.literal("background.updated"),
    pendingCount: z.number().int().nonnegative(),
    /** How many of those are agents, whose work belongs to their turn; all of them when absent. */
    agentCount: z.number().int().nonnegative().optional(),
  }),
  /**
   * The CLI is at work on something it cannot show yet. Only the wait for a silent turn reads it:
   * it is not stored and not sent to clients. At most one every ten seconds.
   */
  z.object({ type: z.literal("alive") }),
]);
export type AdapterEvent = z.infer<typeof AdapterEventSchema>;
export type AdapterEventType = AdapterEvent["type"];
