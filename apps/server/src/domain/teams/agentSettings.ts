import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";

/**
 * Project files a coding CLI loads as settings. Their environment, helper commands, MCP servers,
 * plugins and permission rules act on this machine, so a folder where they were edited is not one to
 * open an agent in.
 */
const SETTINGS_PATHS = [
  ".claude",
  ".mcp.json",
  ".codex",
  ".gemini",
  ".qwen",
  "opencode.json",
  "opencode.jsonc",
  ".opencode/opencode.json",
  ".opencode/opencode.jsonc",
  // Agent and mode files replace the permission rules a read-only OpenCode agent starts with.
  ".opencode/agent",
  ".opencode/agents",
  ".opencode/mode",
  ".opencode/modes",
  ".opencode/plugin",
  ".opencode/plugins",
  ".opencode/tool",
  ".opencode/tools",
];

/** What a CLI writes there while it works and does not load as settings. */
const WORKING_PATHS = [
  ".claude/worktrees",
  ".claude/agent-memory",
  ".claude/agent-memory-local",
  ".claude/*.lock",
];

const NAMED = 5;

/**
 * The settings files in `cwd` that differ from `commit`, ignored ones included. `envFile` adds the
 * project .env, which only some CLIs load.
 */
export function changedAgentSettings(
  git: WorkspaceGit,
  cwd: string,
  commit: string,
  options: { envFile?: boolean } = {},
): Promise<string[]> {
  const paths = options.envFile === true ? [...SETTINGS_PATHS, ".env"] : SETTINGS_PATHS;
  return git.changedOnDisk(cwd, commit, paths, WORKING_PATHS);
}

/** Why no agent is opened in a folder whose settings changed. */
export function settingsChangedReason(files: readonly string[]): string {
  const named = files.slice(0, NAMED).join(", ");
  const more = files.length > NAMED ? ` and ${files.length - NAMED} more` : "";
  return `Agent settings changed in the task folder (${named}${more}), and an agent opened there would load them`;
}
