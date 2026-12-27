import { z } from "zod";

import { GroupSchema } from "./orchestration/groups.js";
import {
  MAX_FAVORITE_MODELS,
  MAX_RECENT_MODELS,
  ModelUseSchema,
  RecentModelSchema,
} from "./provider/modelUse.js";
import { McpServerModeSchema } from "./mcp/mcpServers.js";
import { PlaybookModeSchema } from "./playbook/playbookModel.js";
import { PermissionModeSchema } from "./provider/permissionModes.js";
import { TeamOptionsSchema } from "./team/teamModel.js";

export const ModelPriceSchema = z.object({
  inputPerMillion: z.number().nonnegative(),
  outputPerMillion: z.number().nonnegative(),
  cachedInputPerMillion: z.number().nonnegative().default(0),
  /** Price of writing to the cache. When absent, the input price is used. */
  cacheWritePerMillion: z.number().nonnegative().optional(),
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
  workingSection: z.boolean().default(false),
  performanceProfile: PerformanceProfileSchema.default("balanced"),
  usageRetentionDays: z.number().int().min(1).max(365).default(92),
  customPrices: z.record(z.string(), ModelPriceSchema).default({}),
  /** Saved model groups used by Council, Fugu, and Team runs. */
  groups: z.array(GroupSchema).default([]),
  defaultGroupId: z.string().min(1).nullable().default(null),
  /** Models the user starred in the model picker, oldest star first. */
  favoriteModels: z.array(ModelUseSchema).max(MAX_FAVORITE_MODELS).default([]),
  /** Models picked lately, each with a use count: ranked by frecency (see provider/modelUse.ts). */
  recentModels: z.array(RecentModelSchema).max(MAX_RECENT_MODELS).default([]),
  /** GrokBot layers (Chief of Staff, specialists, runtime, connectors): off runs plain teams. */
  grokBotEnabled: z.boolean().default(true),
  /** Council seats, playbook turns and team agents but the Conductor start lean on Claude Code and Codex. */
  leanTeamAgents: z.boolean().default(true),
  /** Claude Code sessions get the owner's MCP servers from Uriel, which starts each at its first call. */
  startMcpWhenUsed: z.boolean().default(true),
  /** The owner's choice for a server, by `McpServerView.id`; a server without one is private. */
  mcpServerModes: z.record(z.string(), McpServerModeSchema).default({}),
  /** How Uriel learns from its own team runs; see playbook/playbookModel.ts. */
  playbookMode: PlaybookModeSchema.default("suggest"),
  /** Minutes of silence after which a running turn is stopped as hung; 0 never stops one. */
  turnIdleMinutes: z.number().int().min(0).max(1440).default(30),
  /** The same while a command, tool or agent runs, which can be silent for a long time. */
  commandIdleMinutes: z.number().int().min(0).max(1440).default(120),
  /** A second `uriel` may join this server with a key from a file; see protocol/terminalInvitation.ts. */
  terminalJoin: z.boolean().default(false),
});
export type Preferences = z.infer<typeof PreferencesSchema>;

const fields = PreferencesSchema.shape;

/**
 * The `preferences.update` patch: every field optional and none defaulted. `.partial()` on
 * PreferencesSchema would still fill each `.default()`, so a one-key patch would reset every
 * other defaulted preference on the server.
 */
export const PreferencesPatchSchema = z
  .object({
    ...fields,
    keybindings: fields.keybindings.unwrap(),
    toolDisplay: fields.toolDisplay.unwrap(),
    announcements: fields.announcements.unwrap(),
    windowTitlePrefix: fields.windowTitlePrefix.unwrap(),
    diffLayout: fields.diffLayout.unwrap(),
    diffHideWhitespace: fields.diffHideWhitespace.unwrap(),
    colorblindDiff: fields.colorblindDiff.unwrap(),
    panelMotionMs: fields.panelMotionMs.unwrap(),
    autoSettleDays: fields.autoSettleDays.unwrap(),
    keepThreadsWithPr: fields.keepThreadsWithPr.unwrap(),
    boringSidebar: fields.boringSidebar.unwrap(),
    workingSection: fields.workingSection.unwrap(),
    performanceProfile: fields.performanceProfile.unwrap(),
    usageRetentionDays: fields.usageRetentionDays.unwrap(),
    customPrices: fields.customPrices.unwrap(),
    groups: fields.groups.unwrap(),
    defaultGroupId: fields.defaultGroupId.unwrap(),
    favoriteModels: fields.favoriteModels.unwrap(),
    recentModels: fields.recentModels.unwrap(),
    grokBotEnabled: fields.grokBotEnabled.unwrap(),
    leanTeamAgents: fields.leanTeamAgents.unwrap(),
    startMcpWhenUsed: fields.startMcpWhenUsed.unwrap(),
    mcpServerModes: fields.mcpServerModes.unwrap(),
    playbookMode: fields.playbookMode.unwrap(),
    turnIdleMinutes: fields.turnIdleMinutes.unwrap(),
    commandIdleMinutes: fields.commandIdleMinutes.unwrap(),
    terminalJoin: fields.terminalJoin.unwrap(),
  })
  .partial();
export type PreferencesPatch = z.infer<typeof PreferencesPatchSchema>;

export const DEFAULT_PREFERENCES: Preferences = {
  theme: "system",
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
  workingSection: false,
  performanceProfile: "balanced",
  usageRetentionDays: 92,
  customPrices: {},
  groups: [],
  defaultGroupId: null,
  favoriteModels: [],
  recentModels: [],
  grokBotEnabled: true,
  leanTeamAgents: true,
  startMcpWhenUsed: true,
  mcpServerModes: {},
  playbookMode: "suggest",
  turnIdleMinutes: 30,
  commandIdleMinutes: 120,
  terminalJoin: false,
};
