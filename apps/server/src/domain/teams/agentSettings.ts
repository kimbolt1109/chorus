import { createHash, randomUUID } from "node:crypto";
import { lstat, readFile, readlink } from "node:fs/promises";
import { join } from "node:path";

import type { TeamRun, TeamTask } from "@chorus/core";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import type { ProviderRegistryPort } from "@/domain/providers/providerPorts.js";

import { nameFiles } from "./taskFolders.js";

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

/**
 * The settings files that git ignores, the project .env included. No snapshot, checkpoint or commit
 * holds them. `snapshot` is the folder as it is now: a commit or a tree.
 */
export function ignoredAgentSettings(
  git: WorkspaceGit,
  cwd: string,
  snapshot: string,
): Promise<string[]> {
  return changedAgentSettings(git, cwd, snapshot, { envFile: true });
}

/**
 * The settings files in `cwd` that differ from `commit`, each with a digest of what is in it, so that
 * `touchedSettings` can tell later which of them somebody wrote since.
 */
export async function readAgentSettings(
  git: WorkspaceGit,
  cwd: string,
  commit: string,
  options: { envFile?: boolean } = {},
): Promise<ReadonlyMap<string, string>> {
  const files = await changedAgentSettings(git, cwd, commit, options);
  const digests = files.map(async (file) => [file, await digestOf(join(cwd, file))] as const);
  return new Map(await Promise.all(digests));
}

/** Those of the files read `after` that were not there `before`, or not like that. */
export function touchedSettings(
  before: ReadonlyMap<string, string>,
  after: ReadonlyMap<string, string>,
): string[] {
  return [...after].filter(([file, digest]) => before.get(file) !== digest).map(([file]) => file);
}

/** What cannot be read is never the same twice. */
async function digestOf(path: string): Promise<string> {
  try {
    const isLink = (await lstat(path)).isSymbolicLink();
    if (isLink) return `link to ${await readlink(path)}`;
    return createHash("sha256")
      .update(await readFile(path))
      .digest("hex");
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    return code === "ENOENT" || code === "ENOTDIR" ? "deleted" : randomUUID();
  }
}

/** Whether an agent this run can open, for `task` or for another, loads the project .env. */
export function runLoadsEnvFile(
  providers: Pick<ProviderRegistryPort, "getEntry">,
  run: TeamRun,
  task: TeamTask | null,
): boolean {
  const { byKind = {}, ...rows } = run.options.routing;
  const refs = [
    ...Object.values(rows).flat(),
    ...Object.values(byKind).flatMap((row) => Object.values(row).flat()),
    task?.assignee,
  ];
  return refs.some((ref) => {
    const entry = ref == null ? null : providers.getEntry(ref.profileId);
    return entry?.profile.enabled === true && entry.capabilities.readsProjectEnvFile === true;
  });
}

/** Why no agent is opened in a folder whose settings changed. */
export function settingsChangedReason(
  files: readonly string[],
  folder: "task folder" | "integration folder" = "task folder",
): string {
  return `Agent settings changed in the ${folder} (${nameFiles(files)}), and an agent opened there would load them`;
}
