import { readdir } from "node:fs/promises";
import { join } from "node:path";

import { z } from "zod";

import type { AdapterDeps } from "@/infrastructure/providers/adapterDeps.js";
import { findProject } from "@/infrastructure/providers/claudeMcp/claudeConfigFiles.js";
import { bringsGuardHook, namesGuardHook } from "@/infrastructure/providers/guardHookFiles.js";

import { codexHome, projectFolders } from "./codexFolders.js";

/**
 * Whose files name a hook that Codex asks before a tool. The owner's exec rules let a command run
 * outside the sandbox, also in Plan mode, and Codex has no switch to leave them out, so the hooks
 * that limit those rules have to stay. Yes as well for one that is off or not trusted: that only
 * leaves hooks on which could have been off.
 */
export interface CodexGuardHooks {
  owner: boolean;
  /** One of the owner's plugins brings one, and it only runs with the plugins on. */
  plugins: boolean;
  project: boolean;
}

export async function readCodexGuardHooks(
  env: AdapterDeps["env"],
  cwd: string,
): Promise<CodexGuardHooks> {
  const home = codexHome(env);
  // Codex takes the hooks of a worktree from the main repository.
  const { place } = await findProject(cwd);
  const project = new Set([...projectFolders(cwd), ...projectFolders(place)]);
  const [owner, plugins, ...inProject] = await Promise.all([
    folderNamesGuard(home),
    anyPluginBringsGuard(join(home, "plugins", "cache")),
    ...[...project].map((folder) => folderNamesGuard(join(folder, ".codex"))),
  ]);
  return { owner, plugins, project: inProject.includes(true) };
}

async function folderNamesGuard(folder: string): Promise<boolean> {
  const files = ["hooks.json", "config.toml"].map((name) => namesGuardHook(join(folder, name)));
  return (await Promise.all(files)).includes(true);
}

/** Codex 0.180.0 keeps an installed plugin in `<marketplace>/<name>/<version>`. */
async function anyPluginBringsGuard(cache: string): Promise<boolean> {
  let folders = [cache];
  for (let depth = 0; depth < 3; depth++) {
    folders = (await Promise.all(folders.map(foldersIn))).flat();
  }
  const manifest = join(".codex-plugin", "plugin.json");
  const brings = await Promise.all(folders.map((folder) => bringsGuardHook(folder, manifest)));
  return brings.includes(true);
}

async function foldersIn(folder: string): Promise<string[]> {
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
  return entries.filter((entry) => !entry.isFile()).map((entry) => join(folder, entry.name));
}

const hookList = z.object({
  data: z.array(
    z.object({
      hooks: z.array(z.object({ key: z.string(), eventName: z.string(), source: z.string() })),
    }),
  ),
});

/**
 * Settings for a thread in which only the owner's own hooks that can stop a tool run, from the
 * answer to `hooks/list`. Null when Codex did not say which hooks there are.
 */
export function onlyOwnerGuardHooks(answer: unknown): Record<string, unknown> | null {
  const list = hookList.safeParse(answer).data;
  if (list === undefined) return null;
  const off = list.data
    .flatMap(({ hooks }) => hooks)
    .filter(({ source, eventName }) => source === "project" || eventName !== "preToolUse");
  return { hooks: { state: Object.fromEntries(off.map(({ key }) => [key, { enabled: false }])) } };
}
