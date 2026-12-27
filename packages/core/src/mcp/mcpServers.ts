import { z } from "zod";

/**
 * How Claude Code sessions get one of the owner's own MCP servers.
 * - private: one copy for each session, started at its first call.
 * - shared:  one copy for all sessions, started at the first call of any of them.
 * - direct:  Claude Code starts it with every session, as it does without Uriel.
 */
export const McpServerModeSchema = z.enum(["private", "shared", "direct"]);
export type McpServerMode = z.infer<typeof McpServerModeSchema>;

export const DEFAULT_MCP_SERVER_MODE: McpServerMode = "private";

/** Where the owner set the server up, in Claude Code's own words. */
export const McpServerScopeSchema = z.enum(["user", "project", "local", "plugin"]);
export type McpServerScope = z.infer<typeof McpServerScopeSchema>;

/** One MCP server that Claude Code was seen to run, for the Settings page. */
export const McpServerViewSchema = z.object({
  /** The key of the owner's choice in `Preferences.mcpServerModes`. */
  id: z.string().min(1),
  name: z.string().min(1),
  scope: McpServerScopeSchema,
  /** The project folder of a project or local server. */
  project: z.string().nullable(),
  /** What the next session gets. */
  mode: McpServerModeSchema,
  /** A project's own server works in that project's folder, so sessions never share one. */
  canShare: z.boolean(),
  /** Why Claude Code always starts this one itself, or null when the owner may choose. */
  directReason: z.string().nullable(),
});
export type McpServerView = z.infer<typeof McpServerViewSchema>;

/** The MCP server RPC methods, as [params, result] schema pairs registered by `protocol/rpc.ts`. */
export const McpServersRpc = {
  "mcpServers.list": [z.object({}), z.object({ servers: z.array(McpServerViewSchema) })],
} as const;
