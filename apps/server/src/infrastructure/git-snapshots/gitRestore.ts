import { lstat, rm, rmdir } from "node:fs/promises";
import { dirname, join } from "node:path";

import { NotFoundError } from "@chorus/core";

import { tellOfLinks } from "@/domain/git/restoreLinks.js";
import type { RemovedLink, RestoreResult } from "@/domain/git/workspaceGit.js";

import { GitError } from "@/infrastructure/git-core/gitError.js";
import { repositoryRoot } from "@/infrastructure/git-core/gitRepository.js";
import type { ToolRunner } from "@/infrastructure/git-core/gitRunner.js";

import { filesCreatedSince } from "./checkpointIgnore.js";
import { filesGivingWay } from "./filesGivingWay.js";
import { FolderLinks, removeLinks } from "./folderLinks.js";
import { checkpointRef } from "./gitRefs.js";
import { snapshotTree, withTemporaryIndex } from "./gitSnapshots.js";
import { linkedFoldersOf } from "./linkedFolders.js";
import { restoreAroundLinks } from "./restoreAroundLinks.js";
import { filesListed, orderRemovals, planRestore, type RestorePlan } from "./restorePlan.js";

/**
 * Puts the working tree back to the checkpoint. Everything that can fail is checked before the
 * first change; files are then written before the leftovers are deleted, so a failure part way
 * leaves the checkpoint's files in place rather than a half-reverted tree. Nothing is written or
 * deleted behind a link, wherever it leads.
 */
export async function restoreCheckpoint(
  git: ToolRunner,
  cwd: string,
  refName: string,
): Promise<RestoreResult> {
  const targetTree = await checkpointTree(git, cwd, refName);
  const root = await repositoryRoot(git, cwd);
  const currentTree = await snapshotTree(git, root);
  if (currentTree === targetTree) return { left: [], unlinked: [] };

  const plan = await planBetween(git, root, currentTree, targetTree);
  return withTemporaryIndex(async (env) => {
    await git.run(["read-tree", targetTree], { cwd: root, env });
    const created = plan.ignoreRulesDiffer
      ? await filesCreatedSince(git, root, env)
      : { files: plan.delete, links: [] };
    const { write, remove, unlink, left } = await restoreAroundLinks(
      root,
      {
        write: plan.write,
        lacking: plan.lacking,
        remove: [...created.files, ...plan.retype],
        links: created.links,
      },
      {
        files: async () => {
          const listed = await git.run(["ls-files", "--stage", "-z"], { cwd: root, env });
          return filesListed(listed.stdout);
        },
        linkedFolders: () => linkedFoldersOf(git, root, refName),
      },
    );
    const { beforeWrite, afterWrite } = orderRemovals(remove, write);
    await assertRemovable(root, [...beforeWrite, ...afterWrite]);

    const unlinked = await removeLinks(root, unlink);
    try {
      throwIfAny(await removeFiles(root, beforeWrite));
      if (write.length > 0) {
        await git.run(["checkout-index", "-f", "-z", "--stdin"], {
          cwd: root,
          env,
          input: `${write.join("\0")}\0`,
        });
      }
      throwIfAny(await removeFiles(root, afterWrite));
    } catch (error) {
      throw namingLinks(error, unlinked);
    }
    for (const { path } of unlinked) await removeEmptyParents(root, dirname(join(root, path)));
    return { left, unlinked };
  });
}

/**
 * `tree`, a snapshot of the working tree, together with the files it leaves out because they are
 * ignored by now, but that restoring the checkpoint deletes or overwrites all the same.
 */
export async function withFilesAtStake(
  git: ToolRunner,
  cwd: string,
  tree: string,
  refName: string,
): Promise<string> {
  const targetTree = await checkpointTree(git, cwd, refName);
  const root = await repositoryRoot(git, cwd);
  const plan = await planBetween(git, root, tree, targetTree);
  const atStake = new Set(await filesGivingWay(root, plan.lacking));
  if (plan.ignoreRulesDiffer) {
    const created = await withTemporaryIndex(async (env) => {
      await git.run(["read-tree", targetTree], { cwd: root, env });
      return filesCreatedSince(git, root, env);
    });
    const links = new FolderLinks(root);
    for (const path of created.files) {
      if ((await links.above(path)) === null) atStake.add(path);
    }
  }
  for (const path of plan.delete) atStake.delete(path);
  if (atStake.size === 0) return tree;
  return withTemporaryIndex(async (env) => {
    await git.run(["read-tree", tree], { cwd: root, env });
    await git.run(["update-index", "--add", "-z", "--stdin"], {
      cwd: root,
      env,
      input: `${[...atStake].join("\0")}\0`,
    });
    return (await git.run(["write-tree"], { cwd: root, env })).stdout.trim();
  });
}

async function checkpointTree(git: ToolRunner, cwd: string, refName: string): Promise<string> {
  const ref = await checkpointRef(git, cwd, refName);
  const found = await git.run(["rev-parse", "--verify", "--quiet", `${ref}^{tree}`], {
    cwd,
    okCodes: "any",
  });
  if (found.code !== 0) throw new NotFoundError("Checkpoint", refName);
  return found.stdout.trim();
}

async function planBetween(
  git: ToolRunner,
  root: string,
  currentTree: string,
  targetTree: string,
): Promise<RestorePlan> {
  const changes = await git.run(
    ["diff-tree", "-r", "-z", "--raw", "--no-renames", currentTree, targetTree],
    { cwd: root },
  );
  return planRestore(changes.stdout);
}

/**
 * Deletes files that no checkpoint holds, such as ignored ones. Git also names those behind a
 * junction, which would be deleted where they really are, so they are left out.
 */
export async function deleteFiles(
  git: ToolRunner,
  cwd: string,
  paths: readonly string[],
): Promise<void> {
  const root = await repositoryRoot(git, cwd);
  const links = new FolderLinks(root);
  const own: string[] = [];
  for (const path of paths) if ((await links.above(path)) === null) own.push(path);
  const [first, ...others] = await removeFiles(root, own);
  if (first === undefined) return;
  const failed = [first, ...others].map(({ path }) => path).join(", ");
  throw new GitError(`Could not delete ${failed}`, { cause: first.error });
}

interface RemovalFailure {
  path: string;
  error: unknown;
}

function throwIfAny(failures: readonly RemovalFailure[]): void {
  const first = failures[0];
  if (first === undefined) return;
  const paths = failures.map((failure) => failure.path).join(", ");
  throw new GitError(`Could not remove ${paths} while restoring the checkpoint`, {
    cause: first.error,
  });
}

/** The links are gone by now, and only this says where they led. */
function namingLinks(error: unknown, unlinked: RemovedLink[]): unknown {
  if (unlinked.length === 0 || !(error instanceof GitError)) return error;
  const told = [`${error.message.replace(/[.\s]+$/, "")}.`, ...tellOfLinks({ left: [], unlinked })];
  return new GitError(told.join(" "), { code: error.code, cause: error });
}

async function assertRemovable(root: string, paths: readonly string[]): Promise<void> {
  for (const path of paths) {
    const info = await lstat(join(root, path)).catch(() => null);
    if (info?.isDirectory() === true) {
      throw new GitError(`${path} is a folder, not a file, so the checkpoint was not restored`);
    }
  }
}

/** Removes each file and the folders it leaves empty; returns the ones that could not be removed. */
async function removeFiles(root: string, paths: readonly string[]): Promise<RemovalFailure[]> {
  const failed: RemovalFailure[] = [];
  for (const path of paths) {
    const file = join(root, path);
    try {
      await rm(file, { force: true });
      await removeEmptyParents(root, dirname(file));
    } catch (error) {
      failed.push({ path, error });
    }
  }
  return failed;
}

/**
 * Removes the folders a deleted file leaves empty, up to the root. Git records no empty folders,
 * so a folder that was already empty at checkpoint time is removed too when a file the run
 * created in it goes. Accepted, see ADR 007: `git checkout` likewise drops a folder once it
 * deletes the last file in it.
 */
async function removeEmptyParents(root: string, start: string): Promise<void> {
  for (let dir = start; dir !== root && dir.startsWith(root); dir = dirname(dir)) {
    try {
      await rmdir(dir);
    } catch {
      return;
    }
  }
}
