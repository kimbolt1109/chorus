import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readdir, rename } from "node:fs/promises";
import { basename, join } from "node:path";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import type { Store } from "@/domain/persistence/store.js";
import { worktreePathKey } from "@/domain/threads/threadWorkspace.js";
import { deleteFolder } from "@/lib/deleteFolder.js";
import type { Logger } from "@/lib/logger.js";

import { keepCopy } from "./keptCopies.js";
import type { TeamPersistence } from "./teamPersistence.js";

const NAMED = 5;
/** How `moveAside` names a folder whose files may be in no copy. */
const KEPT = /\.kept-[0-9a-f]{8}$/;

export interface TaskFolderDeps {
  git: WorkspaceGit;
  /** Told, as a line in the run, where a copy of uncommitted files is. */
  persistence: Pick<TeamPersistence, "postSystem">;
  logger: Logger;
}

/** The first few files by name and how many more there are. */
export function nameFiles(files: readonly string[]): string {
  const more = files.length > NAMED ? ` and ${files.length - NAMED} more` : "";
  return `${files.slice(0, NAMED).join(", ")}${more}`;
}

/**
 * Keeps a copy of the files in `cwd` that are in no commit, before they are cleared away. Answers
 * with a line that says where the copy is, or null when everything is committed.
 */
export async function keepLeftFiles(
  git: WorkspaceGit,
  cwd: string,
  scope: string,
): Promise<string | null> {
  const files = await git.uncommittedPaths(cwd);
  if (files.length === 0) return null;
  const copy = await keepCopy(git, cwd, scope, { why: "left", message: "left without a commit" });
  return `files that were not committed (${nameFiles(files)}) are kept in commit ${copy.slice(0, 12)}`;
}

/**
 * Removes task folders of a run, after keeping a copy of what was never committed in them. A folder
 * that cannot be copied stays, as does one with a repository of its own in it, which no copy holds,
 * and a locked one, which is being kept on purpose. With `unsaved: "keep"` a folder with such files
 * is left as it is instead.
 */
export async function removeTaskFolders(
  deps: TaskFolderDeps,
  runId: string,
  projectPath: string,
  paths: Iterable<string>,
  unsaved: "copy" | "keep" = "copy",
): Promise<void> {
  const wanted = new Set([...paths].map(worktreePathKey));
  if (wanted.size === 0) return;
  try {
    const listed = await deps.git.listWorktrees(projectPath);
    const found = listed.filter((e) => e.locked !== true && wanted.has(worktreePathKey(e.path)));
    await Promise.all(
      found.map(({ path }) => removeTaskFolder(deps, { runId, projectPath, path, unsaved })),
    );
  } catch (error) {
    deps.logger.warn("could not list the task folders to remove", { runId, projectPath, error });
  }
}

async function removeTaskFolder(
  deps: TaskFolderDeps,
  folder: { runId: string; projectPath: string; path: string; unsaved: "copy" | "keep" },
): Promise<void> {
  const { runId, projectPath, path } = folder;
  const name = basename(path);
  try {
    const nested = existsSync(path) ? await deps.git.nestedRepositories(path) : [];
    if (nested.length > 0) {
      await keepForGood(deps, projectPath, path);
      deps.persistence.postSystem(
        runId,
        `Folder ${path} stays, because it holds a git repository of its own (${nameFiles(nested)}), which cannot be copied.`,
      );
      return;
    }
    const left =
      folder.unsaved === "keep" && existsSync(path) ? await deps.git.uncommittedPaths(path) : [];
    if (left.length > 0) {
      const files = nameFiles(left);
      deps.persistence.postSystem(runId, `Folder ${path} stays, with unsaved files (${files}).`);
      return;
    }
    const kept = existsSync(path)
      ? await keepLeftFiles(deps.git, path, `team/${runId}/${name}`)
      : null;
    if (kept !== null) deps.persistence.postSystem(runId, `Folder ${name}: ${kept}`);
  } catch (error) {
    deps.logger.warn("kept a task folder that could not be copied", { path, error });
    deps.persistence.postSystem(
      runId,
      `Folder ${path} was not removed, because its uncommitted files could not be copied.`,
    );
    return;
  }
  await removeWorktreeSafely(deps.git, projectPath, path, deps.logger);
}

/** Locks the folder, so that no later clean-up looks at it, or says that it stays, once more. */
async function keepForGood(deps: TaskFolderDeps, projectPath: string, path: string): Promise<void> {
  try {
    await deps.git.lockWorktree(projectPath, path, "Uriel kept this folder: it holds a repository");
  } catch (error) {
    deps.logger.warn("could not lock the kept folder", { path, error });
  }
}

/**
 * Puts the folder of a branch back where it was when it is gone, by whoever's hand. What git could
 * not delete of it, such as a file in use, is moved aside. So is what was in a folder that lost its
 * `.git`: no copy may hold that, so `onKept` hears where it is.
 */
export async function restoreFolder(
  git: WorkspaceGit,
  projectPath: string,
  { path, branch }: { path: string; branch: string },
  onKept?: (kept: string) => void,
): Promise<void> {
  const key = worktreePathKey(path);
  const listed = await git.listWorktrees(projectPath);
  const registered = listed.find((entry) => worktreePathKey(entry.path) === key);
  if (registered !== undefined && registered.missing !== true) return;
  const aside = await moveAside(path, registered === undefined ? "left" : "kept");
  if (registered !== undefined) {
    if (aside !== null) onKept?.(aside);
    // Git refuses to make a folder it still has on its list.
    await git.removeWorktree(projectPath, path);
  }
  await git.createWorktree(projectPath, { path, branch, baseRef: branch, existingBranch: true });
}

/** Renames a folder that has something in it; answers with its new path, or null when it has not. */
export async function moveAside(path: string, why: "left" | "kept"): Promise<string | null> {
  const left = await readdir(path).catch(() => []);
  if (left.length === 0) return null;
  const aside = `${path}.${why}-${randomUUID().slice(0, 8)}`;
  await rename(path, aside);
  return aside;
}

/**
 * Call when nothing works in the run any more: deletes what git could not delete of its folders, such
 * as a file that was in use. Git no longer knows such a folder and it has no `.git`, because only a
 * folder whose work was saved is ever removed.
 */
export async function deleteRemains(
  { git, logger }: Pick<TaskFolderDeps, "git" | "logger">,
  runFolder: string,
  projectPath: string,
): Promise<void> {
  try {
    const listed = await git.listWorktrees(projectPath);
    const known = new Set(listed.map((entry) => worktreePathKey(entry.path)));
    for (const entry of await readdir(runFolder, { withFileTypes: true }).catch(() => [])) {
      const path = join(runFolder, entry.name);
      if (!entry.isDirectory() || KEPT.test(entry.name)) continue;
      if (known.has(worktreePathKey(path)) || existsSync(join(path, ".git"))) continue;
      await deleteFolder(path);
    }
  } catch (error) {
    logger.warn("could not delete what is left of a run's folders", { runFolder, error });
  }
}

export async function removeWorktreeSafely(
  git: WorkspaceGit,
  projectPath: string,
  worktreePath: string,
  logger: Logger,
): Promise<void> {
  try {
    await git.removeWorktree(projectPath, worktreePath);
  } catch (error) {
    logger.warn("failed to remove worktree", { projectPath, worktreePath, error });
  }
}

export function cleanupThreadWorktrees(
  deps: TaskFolderDeps & { store: Pick<Store, "getThread"> },
  runId: string,
  projectPath: string,
  threadIds: readonly string[],
): Promise<void> {
  const paths = threadIds.flatMap((id) => deps.store.getThread(id)?.worktree?.path ?? []);
  return removeTaskFolders(deps, runId, projectPath, paths);
}
