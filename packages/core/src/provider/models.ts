import { z } from "zod";

/** Which adapter family drives the CLI. "acp" covers agy/opencode/ACP; "tui" bridges any interactive CLI/TUI. */
export const ProviderKindSchema = z.enum([
  "claude",
  "codex",
  "acp",
  "qwen",
  "hermes",
  "tui",
  "replay",
]);
export type ProviderKind = z.infer<typeof ProviderKindSchema>;

/** Reasoning effort, mapped per adapter to the CLI's own levels. */
export const EffortSchema = z.enum([
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "thinking",
]);
export type Effort = z.infer<typeof EffortSchema>;

/** The model a session runs, as the CLI names it (e.g. "opus", "gpt-6.2-sol", "gemini-4-neon-high"). */
export const ModelSelectionSchema = z.object({
  model: z.string().min(1),
  effort: EffortSchema.optional(),
});
export type ModelSelection = z.infer<typeof ModelSelectionSchema>;

/** A model on a specific provider profile: what routing tables and team assignments store. */
export const ModelRefSchema = ModelSelectionSchema.extend({
  profileId: z.string().min(1),
});
export type ModelRef = z.infer<typeof ModelRefSchema>;

/** A model a profile offers, as listed by the CLI. */
export const ModelInfoSchema = z.object({
  id: z.string().min(1),
  label: z.string(),
  efforts: z.array(EffortSchema),
  defaultEffort: EffortSchema.optional(),
  /** Quota pool the model draws from (e.g. agy "gemini" vs "3p"); null when the CLI has one pool. */
  quotaPool: z.string().nullable(),
  contextWindow: z.number().int().positive().optional(),
  /** The model that an entry such as Claude's "default" stands for now, where the CLI says so. */
  resolvedModel: z.string().min(1).optional(),
  /**
   * The vendor or family a long catalogue files this model under (OpenCode: the provider id,
   * such as `opencode-go`). Matches a `ProviderStatus.groups` id; absent for a flat list.
   */
  group: z.string().min(1).optional(),
});
export type ModelInfo = z.infer<typeof ModelInfoSchema>;
