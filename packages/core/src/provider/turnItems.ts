import { z } from "zod";

import { ModelRefSchema } from "./models.js";

export const ItemStatusSchema = z.enum([
  "pending",
  "running",
  "completed",
  "failed",
  "declined",
  "interrupted",
]);
export type ItemStatus = z.infer<typeof ItemStatusSchema>;

/** Why something stopped. `message` must already have credentials redacted. */
export const FailureSchema = z.object({
  class: z.enum([
    "usage_limit",
    "auth",
    "provider_error",
    "transport_error",
    "permission_error",
    "validation_error",
    "unknown",
  ]),
  message: z.string().max(4096),
  code: z.string().max(128).optional(),
  retryable: z.boolean(),
  /** ISO-8601 time a usage limit resets, when known. */
  resetsAt: z.string().optional(),
  /** The provider did not answer, or said it cannot now: the same turn can succeed later. */
  outage: z.literal(true).optional(),
});
export type Failure = z.infer<typeof FailureSchema>;

/**
 * Per-turn token accounting normalized across providers: `inputTokens` is total input tokens
 * (including any `cachedInputTokens` served from prompt cache).
 */
export const TokenUsageSchema = z.object({
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  cachedInputTokens: z.number().int().nonnegative().optional(),
  /** Tokens currently in the context window and its size, when the CLI reports them. */
  contextTokens: z.number().int().nonnegative().optional(),
  contextWindow: z.number().int().positive().optional(),
});
export type TokenUsage = z.infer<typeof TokenUsageSchema>;

/** A file the user attached. Stored outside the project workspace; `path` is absolute. */
export const AttachmentSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(["image", "file"]),
  name: z.string(),
  mime: z.string(),
  path: z.string(),
  bytes: z.number().int().nonnegative(),
});
export type Attachment = z.infer<typeof AttachmentSchema>;

const base = {
  /** Stable within the run; adapters derive it from the native item id where one exists. */
  id: z.string().min(1),
  status: ItemStatusSchema,
  /** Set when the item belongs to a provider-native subagent (renders nested). */
  parentItemId: z.string().optional(),
};

const OUTPUT_PREVIEW_MAX = 16_384;
const FAILURE_TEXT_MAX = 4096;

export const TurnItemSchema = z.discriminatedUnion("type", [
  z.object({
    ...base,
    type: z.literal("user_message"),
    text: z.string(),
    attachments: z.array(AttachmentSchema),
    /** Set by Uriel alone, never by a CLI, whose copy of a message can hold more than that. */
    fromOwner: z.boolean().optional(),
    /** The id the sender gave a message that joined a running turn. */
    clientMessageId: z.string().optional(),
  }),
  /**
   * Whole text so far (snapshot, not a delta). `streaming` is true until the message completes;
   * until then the copy a client gets can be well behind the item's `output` topic.
   */
  z.object({
    ...base,
    type: z.literal("assistant_message"),
    text: z.string(),
    streaming: z.boolean(),
  }),
  z.object({ ...base, type: z.literal("reasoning"), text: z.string(), streaming: z.boolean() }),
  z.object({
    ...base,
    type: z.literal("todo_list"),
    entries: z.array(
      z.object({ text: z.string(), status: z.enum(["pending", "in_progress", "completed"]) }),
    ),
  }),
  /** A plan proposed in plan mode (markdown), waiting for the user to accept. */
  z.object({ ...base, type: z.literal("proposed_plan"), markdown: z.string() }),
  z.object({
    ...base,
    type: z.literal("command"),
    command: z.string(),
    cwd: z.string().optional(),
    exitCode: z.number().int().optional(),
    /** Tail of the output, capped; the live stream goes through the unpersisted output channel. */
    outputPreview: z.string().max(OUTPUT_PREVIEW_MAX).optional(),
    outputTruncated: z.boolean().default(false),
  }),
  z.object({
    ...base,
    type: z.literal("file_change"),
    changes: z.array(
      z.object({
        path: z.string(),
        kind: z.enum(["add", "modify", "delete", "rename"]),
        movePath: z.string().optional(),
        /** Unified diff when the CLI provides it. */
        diff: z.string().optional(),
        /** True when `diff` leaves lines out because the change was too large to keep. */
        diffTruncated: z.boolean().optional(),
      }),
    ),
    /** Why the edit failed, in the CLI's own words. */
    failure: z.string().max(FAILURE_TEXT_MAX).optional(),
  }),
  /** Any other tool: reads, searches, web fetches, MCP tools. */
  z.object({
    ...base,
    type: z.literal("tool_call"),
    toolName: z.string(),
    kind: z.enum(["read", "search", "fetch", "web_search", "mcp", "other"]),
    title: z.string(),
    inputPreview: z.string().max(OUTPUT_PREVIEW_MAX).optional(),
    resultPreview: z.string().max(OUTPUT_PREVIEW_MAX).optional(),
    /** True when `resultPreview` leaves part of the result out. */
    resultTruncated: z.boolean().optional(),
  }),
  z.object({
    ...base,
    type: z.literal("subagent"),
    name: z.string(),
    description: z.string(),
    summary: z.string().optional(),
  }),
  /** Inline marker for an approval or question; the request itself lives in the requests projection. */
  z.object({ ...base, type: z.literal("request"), requestId: z.string().min(1) }),
  z.object({ ...base, type: z.literal("error"), failure: FailureSchema }),
  z.object({
    ...base,
    type: z.literal("notice"),
    level: z.enum(["info", "warning"]),
    text: z.string(),
  }),
  /** Context carried over when a thread switches provider/model or a reviewer takes over. */
  z.object({
    ...base,
    type: z.literal("handoff"),
    from: ModelRefSchema,
    to: ModelRefSchema,
    summary: z.string(),
  }),
]);
export type TurnItem = z.infer<typeof TurnItemSchema>;
export type TurnItemType = TurnItem["type"];
