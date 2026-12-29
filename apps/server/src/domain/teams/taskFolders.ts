import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readdir, rename, rmdir } from "node:fs/promises";
import { basename, join } from "node:path";

import type { TeamTask } from "@chorus/core";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import type { Store } from "@/domain/persistence/store.js";
import { DeletedWorktrees, isRemains } from "@/domain/threads/deletedWorktrees.js";
import { worktreePathKey } from "@/domain/threads/threadWorkspace.js";
import type { Logger } from "@/lib/logger.js";

import { keepCopy } from "./keptCopies.js";

const NAMED = 5;
/** How `moveAside` names a folder whose files may be in no copy. */
const KEPT = /\.kept-[0-9a-f]{8}$/;

export interface TaskFolderDeps {
  git: WorkspaceGit;
  /** Told, as a line in the run, where a copy of uncommitted files is. */
  persistence: { postSystem(runId: string, text: string): unknown };
  logger: Logger;
}

/** As `keepLeftFiles`, for a folder whose last commit is on no branch: the copy holds both. */
async function keepOffBranch(git: WorkspaceGit, cwd: string, scope: string): Promise<string> {
  const files = await git.uncommittedPaths(cwd);
  const message = "left on no branch";
  const copy = await keepCopy(git, cwd, scope, { why: "off-branch", message });
  const also = files.length === 0 ? "" : ` and files that were not committed (${nameFiles(files)})`;
  return `commits that are on no branch${also} are kept in commit ${copy.slice(0, 12)}`;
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
 * Removes task folders of a run, after keeping a copy of what was never committed in them, or was
 * committed on no branch. A folder that cannot be copied stays, as does one with a repository of its
 * own in it, which no copy holds, and a locked one, which is being kept on purpose. With
 * `unsaved: "keep"` a folder with such work is left as it is instead. One that git never finished
 * making holds nobody's work.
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
      found.map(({ path, branch, halfMade }) =>
        halfMade
          ? removeWorktreeSafely(deps.git, projectPath, path, deps.logger)
          : removeTaskFolder(deps, {
              runId,
              projectPath,
              path,
              unsaved,
              isDetached: branch === null,
            }),
      ),
    );
  } catch (error) {
    deps.logger.warn("could not list the task folders to remove", { runId, projectPath, error });
  }
}

async function removeTaskFolder(
  deps: TaskFolderDeps,
  folder: {
    runId: string;
    projectPath: string;
    path: string;
    unsaved: "copy" | "keep";
    isDetached: boolean;
  },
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
    const isOffBranch = folder.isDetached && existsSync(path) && !(await deps.git.isOnBranch(path));
    if (folder.unsaved === "keep" && isOffBranch) {
      const stays = `Folder ${path} stays, with commits that are on no branch.`;
      deps.persistence.postSystem(runId, stays);
      return;
    }
    const left =
      folder.unsaved === "keep" && existsSync(path) ? await deps.git.uncommittedPaths(path) : [];
    if (left.length > 0) {
      const files = nameFiles(left);
      deps.persistence.postSystem(runId, `Folder ${path} stays, with unsaved files (${files}).`);
      return;
    }
    const keep = isOffBranch ? keepOffBranch : keepLeftFiles;
    const kept = existsSync(path) ? await keep(deps.git, path, `team/${runId}/${name}`) : null;
    if (kept !== null) deps.persistence.postSystem(runId, `Folder ${name}: ${kept}`);
  } catch (error) {
    deps.logger.warn("kept a task folder that could not be copied", { path, error });
    const what = folder.isDetached ? "commits and uncommitted files" : "uncommitted files";
    deps.persistence.postSystem(
      runId,
      `Folder ${path} was not removed, because its ${what} could not be copied.`,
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
 * Puts the folder of a branch back where it was when it is gone, by whoever's hand. What is in the
 * way there is moved aside; `onKept` hears where it is when no copy may hold it. Answers whether it
 * was made again.
 */
export async function restoreFolder(
  git: WorkspaceGit,
  projectPath: string,
  { path, branch }: { path: string; branch: string },
  onKept?: (kept: string) => void,
): Promise<boolean> {
  const key = worktreePathKey(path);
  const listed = await git.listWorktrees(projectPath);
  const registered = listed.find((entry) => worktreePathKey(entry.path) === key);
  if (registered !== undefined && registered.missing !== true) return false;
  const kept = await moveAside(path);
  if (kept !== null) onKept?.(kept);
  // Git refuses to make a folder it still has on its list.
  if (registered !== undefined) await git.removeWorktree(projectPath, path);
  await git.createWorktree(projectPath, { path, branch, baseRef: branch, existingBranch: true });
  return true;
}

/**
 * Clears the path of a folder that is no worktree any more, so that git can forget it or make it
 * again. Answers with the new path of what was in it, or null when nothing in it can be missed: it
 * was empty, or only what is left of a folder that was removed after its files had been saved.
 */
export async function moveAside(path: string): Promise<string | null> {
  const names = await readdir(path).catch(() => null);
  if (names === null) return null;
  if (names.length === 0) {
    // One that a program has open stays, and git makes a new worktree in it.
    await rmdir(path).catch(() => undefined);
    return null;
  }
  const isLeft = await isRemains(path);
  const aside = `${path}.${isLeft ? "left" : "kept"}-${randomUUID().slice(0, 8)}`;
  await rename(path, aside);
  return isLeft ? null : aside;
}

/** Tells the owner where `moveAside` put the files of a task's folder. */
export function lostGitNotice(task: TeamTask, kept: string): string {
  return `Task "${task.planned.id}": its folder had lost its .git file, so it was made again from the last commit. What was in it is now in ${kept}`;
}

/**
 * Call when nothing works in the run any more: deletes what is left of its removed folders. Any other
 * folder that git does not know stays, and the run names it, because its files may be in no copy.
 */
export async function clearRunFolder(
  deps: TaskFolderDeps & { worktreesDir: string },
  runId: string,
  projectPath: string,
): Promise<void> {
  const folder = join(deps.worktreesDir, `team-${runId}`);
  try {
    await new DeletedWorktrees(deps.worktreesDir, deps.logger).takeRemainsIn(folder);
    const listed = await deps.git.listWorktrees(projectPath);
    const known = new Set(listed.map((entry) => worktreePathKey(entry.path)));
    for (const entry of await readdir(folder, { withFileTypes: true }).catch(() => [])) {
      const path = join(folder, entry.name);
      if (!entry.isDirectory() || KEPT.test(entry.name) || known.has(worktreePathKey(path)))
        continue;
      if ((await isRemains(path)) || (await readdir(path)).length === 0) continue;
      deps.persistence.postSystem(
        runId,
        `Folder ${path} stays: git does not know it any more, so its files may be in no copy.`,
      );
    }
  } catch (error) {
    deps.logger.warn("could not clear a run's folder", { runId, error });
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
