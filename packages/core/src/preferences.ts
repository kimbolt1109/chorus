import { z } from "zod";

import { PermissionModeSchema } from "./provider/permissionModes.js";
import { TeamOptionsSchema } from "./team/teamModel.js";

export const ModelPriceSchema = z.object({
  inputPerMillion: z.number().nonnegative(),
  outputPerMillion: z.number().nonnegative(),
  cachedInputPerMillion: z.number().nonnegative().default(0),
});
export type ModelPrice = z.infer<typeof ModelPriceSchema>;

export const ToolDisplayModeSchema = z.enum(["all", "hide_successful", "hide_all", "zen"]);
export type ToolDisplayMode = z.infer<typeof ToolDisplayModeSchema>;

export const AnnouncementModeSchema = z.enum(["status", "status_and_messages", "everything"]);
export type AnnouncementMode = z.infer<typeof AnnouncementModeSchema>;

export const PerformanceProfileSchema = z.enum(["balanced", "performance", "battery"]);
export type PerformanceProfile = z.infer<typeof PerformanceProfileSchema>;

/** User preferences, persisted by the server as JSON. Every field has a default. */
export const PreferencesSchema = z.object({
  theme: z.enum(["system", "light", "dark"]),
  /** "paragraph": assistant text appears at markdown boundaries (<= every 400 ms); "turn": on completion. */
  streaming: z.enum(["paragraph", "turn"]),
  sendKey: z.enum(["enter", "mod-enter"]),
  defaultProfileId: z.string().nullable(),
  defaultMode: PermissionModeSchema,
  /** Desktop/browser notifications when a turn needs approval or a team run hits a gate. */
  notifications: z.boolean(),
  /** Defaults for new team runs; null until the user (or first-run setup) fills the routing table. */
  teamDefaults: TeamOptionsSchema.nullable(),
  /** Remote access: off by default; when on, the server also listens on `host` (LAN/Tailscale IP). */
  remote: z.object({
    enabled: z.boolean(),
    host: z.string(),
    port: z.number().int().min(1).max(65535),
  }),
  /** Command id -> custom chord like "Mod+Shift+P", or null when the command is unbound. */
  keybindings: z.record(z.string(), z.string().nullable()).default({}),
  toolDisplay: ToolDisplayModeSchema.default("all"),
  announcements: AnnouncementModeSchema.default("status"),
  windowTitlePrefix: z.boolean().default(true),
  diffLayout: z.enum(["unified", "split"]).default("unified"),
  diffHideWhitespace: z.boolean().default(false),
  colorblindDiff: z.boolean().default(false),
  panelMotionMs: z.number().int().min(0).max(400).default(160),
  autoSettleDays: z.number().int().min(0).max(365).default(7),
  keepThreadsWithPr: z.boolean().default(true),
  boringSidebar: z.boolean().default(false),
  workingSection: z.boolean().default(true),
  performanceProfile: PerformanceProfileSchema.default("balanced"),
  usageRetentionDays: z.number().int().min(1).max(365).default(92),
  customPrices: z.record(z.string(), ModelPriceSchema).default({}),
});
export type Preferences = z.infer<typeof PreferencesSchema>;

export const DEFAULT_PREFERENCES: Preferences = {
  theme: "dark",
  streaming: "paragraph",
  sendKey: "enter",
  defaultProfileId: null,
  defaultMode: "ask",
  notifications: true,
  teamDefaults: null,
  remote: { enabled: false, host: "0.0.0.0", port: 4317 },
  keybindings: {},
  toolDisplay: "all",
  announcements: "status",
  windowTitlePrefix: true,
  diffLayout: "unified",
  diffHideWhitespace: false,
  colorblindDiff: false,
  panelMotionMs: 160,
  autoSettleDays: 7,
  keepThreadsWithPr: true,
  boringSidebar: false,
  workingSection: true,
  performanceProfile: "balanced",
  usageRetentionDays: 92,
  customPrices: {},
};
