import { z } from "zod";

import { PermissionModeSchema } from "./permissionModes.js";

/**
 * What a provider session can honestly do. The server and UI branch on these flags, never on
 * provider names. A flag left true that fails at runtime is a bug in the adapter.
 */
export const ProviderCapabilitiesSchema = z.object({
  /** Modes the CLI enforces natively. Chorus never emulates a mode by auto-answering approvals. */
  permissionModes: z.array(PermissionModeSchema).min(1),
  supportsInterrupt: z.boolean(),
  /** A stopped or crashed session can be resumed from its native session id. */
  supportsResume: z.boolean(),
  /** A session can be branched into a new native session that keeps the history. */
  supportsFork: z.boolean(),
  /** A message can be sent into a running turn without interrupting it. */
  supportsSteer: z.boolean(),
  supportsModelSwitch: z.boolean(),
  supportsModeSwitch: z.boolean(),
  /** The CLI asks Chorus before acting (approval round trip). */
  supportsApprovals: z.boolean(),
  /** The CLI can ask the user structured questions mid-turn. */
  supportsQuestions: z.boolean(),
  /** Extra text can be appended to the system prompt (role prompts for team agents). */
  supportsSystemPromptAppend: z.boolean(),
  /** MCP servers can be attached per session (used for the team board tools). */
  supportsMcpInjection: z.boolean(),
  /** Image attachments go to the model. */
  supportsImages: z.boolean(),
  /** The CLI loads a project's .env into its own environment, so one another agent wrote steers it. */
  readsProjectEnvFile: z.boolean().optional(),
  /** Every turn is a new start for the CLI, so each message has to carry the conversation. */
  forgetsBetweenTurns: z.boolean().optional(),
  /** The most characters one turn may have, counted as they are quoted on a Windows command line. */
  turnTextLimit: z.number().int().positive().optional(),
  /**
   * A thread can be light: its sessions leave out what the owner set up for themselves. Says what
   * happens to the hooks and MCP servers the project sets up. Absent when there is no such mode.
   */
  lightThreads: z.enum(["keepsProject", "leavesProjectOut"]).optional(),
  /** Live command output is streamed while a command runs. */
  streamsCommandOutput: z.boolean(),
  /** Work (subagents, background tasks) can continue and start new turns after a turn ends. */
  hasBackgroundWork: z.boolean(),
  /** The CLI reports subscription quota (5-hour / weekly windows). */
  reportsQuota: z.boolean(),
});
export type ProviderCapabilities = z.infer<typeof ProviderCapabilitiesSchema>;
