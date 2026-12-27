import { z } from "zod";

import { ModelInfoSchema, ProviderKindSchema } from "./models.js";

/** ACP agents that need small, version-gated behaviour outside the ACP spec. */
export const AcpFlavorSchema = z.enum(["agy", "opencode", "generic"]);
export type AcpFlavor = z.infer<typeof AcpFlavorSchema>;

/**
 * One configured CLI account. Two profiles of the same kind share no state (e.g. two Google
 * accounts on agy). Chorus never stores credentials: the CLI keeps its own login.
 */
export const ProviderProfileSchema = z.object({
  id: z.string().min(1),
  kind: ProviderKindSchema,
  label: z.string().min(1),
  /** Absolute path to the CLI executable; null means auto-detect. */
  binaryPath: z.string().nullable(),
  enabled: z.boolean(),
  /** Only for kind "acp". */
  flavor: AcpFlavorSchema.optional(),
  /**
   * Only for kind "acp" with flavor "generic": arguments placed after the executable to start
   * the agent in ACP mode (agents differ: `acp`, `--acp`, none). Omitted means `["acp"]`.
   */
  launchArgs: z.array(z.string()).max(32).optional(),
  /**
   * Only for kind "tui": executable + arguments for a generic TUI/CLI coding agent bridge
   * (e.g. ["aider", "--no-auto-commits"] or ["gemini"]).
   */
  tuiCommand: z.array(z.string()).max(32).optional(),
  /** Optional saved custom Switchboard backend id bound to this profile. */
  backendId: z.string().min(1).nullable().optional(),
  /** Run with a Uriel-managed config profile instead of the user's (no user hooks, plugins, skills). */
  lean: z.boolean().default(false),
  /** Maximum concurrent sessions Chorus opens on this account. */
  maxConcurrentSessions: z.number().int().min(1).default(2),
});
export type ProviderProfile = z.infer<typeof ProviderProfileSchema>;

/** One quota window, e.g. Claude's 5-hour window or agy's weekly Gemini pool. */
export const QuotaWindowSchema = z.object({
  id: z.string().min(1),
  label: z.string(),
  /** 0-100. */
  usedPercent: z.number().min(0).max(100),
  /** ISO-8601, or null when the CLI does not say. */
  resetsAt: z.string().nullable(),
  /** Pool name when a CLI has several (agy "gemini" / "3p"); null otherwise. */
  pool: z.string().nullable(),
  /** How long the window is; missing when that is not known. */
  minutes: z.number().positive().optional().catch(undefined),
});
export type QuotaWindow = z.infer<typeof QuotaWindowSchema>;

export const UsageSnapshotSchema = z.object({
  profileId: z.string().min(1),
  windows: z.array(QuotaWindowSchema),
  /** ISO-8601 time the snapshot was read. */
  readAt: z.string(),
  source: z.enum(["cli-call", "live-event"]),
});
export type UsageSnapshot = z.infer<typeof UsageSnapshotSchema>;

/** Result of a passive probe: never opens a model session. */
/** One vendor inside a multi-vendor CLI (OpenCode's `opencode-go`, `openrouter`, ...). */
export const ProviderGroupSchema = z.object({
  /** The id `ModelInfo.group` carries. */
  id: z.string().min(1),
  label: z.string().min(1),
  /** True when the CLI holds a credential for this vendor on this PC. */
  connected: z.boolean(),
});
export type ProviderGroup = z.infer<typeof ProviderGroupSchema>;

export const ProviderStatusSchema = z.object({
  profileId: z.string().min(1),
  installed: z.boolean(),
  version: z.string().nullable(),
  /** "unknown" when signing-in state cannot be read without opening a session. */
  signedIn: z.enum(["yes", "no", "unknown"]),
  binaryPath: z.string().nullable(),
  models: z.array(ModelInfoSchema),
  warnings: z.array(z.string()),
  /** ISO-8601. */
  checkedAt: z.string(),
  /** The vendors behind `models`, with which of them are connected; absent for a one-vendor CLI. */
  groups: z.array(ProviderGroupSchema).optional(),
});
export type ProviderStatus = z.infer<typeof ProviderStatusSchema>;
