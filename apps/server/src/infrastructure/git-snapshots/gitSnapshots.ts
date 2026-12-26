import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { headCommit } from "@/infrastructure/git-core/gitRepository.js";
import type { ToolRunner } from "@/infrastructure/git-core/gitRunner.js";

const WHOLE_TREE = ":/";

/** Runs `use` with GIT_INDEX_FILE pointing at a throwaway index that is deleted afterwards. */
export async function withTemporaryIndex<T>(
  use: (env: Record<string, string>) => Promise<T>,
): Promise<T> {
  const indexFile = join(tmpdir(), `chorus-index-${randomUUID()}`);
  try {
    return await use({ GIT_INDEX_FILE: indexFile });
  } finally {
    await rm(indexFile, { force: true });
    await rm(`${indexFile}.lock`, { force: true });
  }
}

/**
 * Tree of the whole working tree, untracked files included and ignored ones left out. The real
 * index is not touched. A directory that is its own repository (`git init`, `cargo new`, a
 * worktree placed inside the repository) is left out, because `git add` cannot record one that has
 * no commit yet and its history is not part of this tree.
 */
export function snapshotTree(git: ToolRunner, cwd: string): Promise<string> {
  return withTemporaryIndex(async (env) => {
    if ((await headCommit(git, cwd)) !== null) await git.run(["read-tree", "HEAD"], { cwd, env });
    await stageWorkingTree(git, cwd, env);
    return (await git.run(["write-tree"], { cwd, env })).stdout.trim();
  });
}

/**
 * Paths at or below `paths` that differ on disk from `commit`, untracked and ignored files
 * included. Letter case is ignored, since Windows and macOS open a name in any case. `except`
 * entries, which may hold `*`, are left out. The real index is neither read nor touched, so
 * flags set on it cannot hide an edit.
 */
export function changedOnDisk(
  git: ToolRunner,
  cwd: string,
  commit: string,
  paths: readonly string[],
  except: readonly string[],
): Promise<string[]> {
  const specs = [
    ...paths.map((path) => `:(top,icase,literal)${path}`),
    ...except.map((path) => `:(top,exclude,icase,glob)${path}`),
  ];
  return withTemporaryIndex(async (env) => {
    await git.run(["read-tree", commit], { cwd, env });
    const edited = await git.run(
      ["diff", "--name-only", "--no-renames", "-z", commit, "--", ...specs],
      {
        cwd,
        env,
      },
    );
    const added = await git.run(["ls-files", "--others", "--full-name", "-z", "--", ...specs], {
      cwd,
      env,
    });
    const found = `${edited.stdout}${added.stdout}`.split("\0").filter((path) => path !== "");
    return [...new Set(found)].sort();
  });
}

/**
 * `git add -A` over the whole working tree, leaving out the untracked directories that are their
 * own repository (see `snapshotTree`). Stages into the index `env` names, or the real one without it.
 */
export async function stageWorkingTree(
  git: ToolRunner,
  cwd: string,
  env?: Record<string, string>,
): Promise<void> {
  const nested = await untrackedRepositories(git, cwd, env);
  const excluded = nested.map((path) => `:(top,exclude,literal)${path}`);
  await git.run(["add", "-A", "--", WHOLE_TREE, ...excluded], { cwd, env });
}

/** Root-relative paths, with a trailing slash, of the untracked directories that hold their own repository. */
async function untrackedRepositories(
  git: ToolRunner,
  cwd: string,
  env?: Record<string, string>,
): Promise<string[]> {
  const listed = await git.run(
    ["ls-files", "--others", "--exclude-standard", "--full-name", "-z", "--", WHOLE_TREE],
    { cwd, env },
  );
  return listed.stdout.split("\0").filter((entry) => entry.endsWith("/"));
}
