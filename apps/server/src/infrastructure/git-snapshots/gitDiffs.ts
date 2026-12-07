import type { Diff } from "@chorus/core";

import type { DiffOptions, DiffStat } from "@/domain/git/workspaceGit.js";

import { GitOutputTooLargeError } from "@/infrastructure/git-core/gitError.js";
import type { ToolRunner } from "@/infrastructure/git-core/gitRunner.js";
import {
  buildDiff,
  parseDiffSummary,
  splitPatches,
  type DiffEntry,
} from "@/infrastructure/git-parsing/diffParser.js";

import { resolveTree } from "./gitRefs.js";
import { snapshotTree } from "./gitSnapshots.js";

const WORKTREE = "worktree";
/** `--submodule=short` pins the gitlink format; `diff.submodule=log` would drop the `diff --git` header the patch split relies on. */
const DIFF_FLAGS = ["--no-color", "--no-ext-diff", "--no-textconv", "--submodule=short", "-M"];

function diffFlags(options: DiffOptions): string[] {
  return options.hideWhitespace === true ? [...DIFF_FLAGS, "-w"] : [...DIFF_FLAGS];
}

export async function diffTrees(
  git: ToolRunner,
  cwd: string,
  from: string,
  to: string,
  options: DiffOptions = {},
): Promise<Diff> {
  const trees = await resolveEnds(git, cwd, from, to);
  if (trees.from === trees.to) return { baseRef: from, files: [] };
  const entries = await readSummary(git, cwd, trees, options);
  if (entries.length === 0) return { baseRef: from, files: [] };
  const patches = await readPatches(git, cwd, trees, options);
  return buildDiff(from, entries, patches, options);
}

export async function diffTreeStat(
  git: ToolRunner,
  cwd: string,
  from: string,
  to: string,
  options: DiffOptions = {},
): Promise<DiffStat> {
  const trees = await resolveEnds(git, cwd, from, to);
  const entries = trees.from === trees.to ? [] : await readSummary(git, cwd, trees, options);
  return {
    files: entries.length,
    additions: entries.reduce((total, entry) => total + entry.additions, 0),
    deletions: entries.reduce((total, entry) => total + entry.deletions, 0),
  };
}

interface TreePair {
  from: string;
  to: string;
}

async function resolveEnds(
  git: ToolRunner,
  cwd: string,
  from: string,
  to: string,
): Promise<TreePair> {
  const fromTree = await resolveTree(git, cwd, from);
  const toTree = to === WORKTREE ? await snapshotTree(git, cwd) : await resolveTree(git, cwd, to);
  return { from: fromTree, to: toTree };
}

async function readSummary(
  git: ToolRunner,
  cwd: string,
  trees: TreePair,
  options: DiffOptions,
): Promise<DiffEntry[]> {
  const result = await git.run(
    ["diff", ...diffFlags(options), "--raw", "--numstat", "-z", trees.from, trees.to],
    { cwd },
  );
  return parseDiffSummary(result.stdout);
}

/** Null when the patch text exceeds the output buffer; the caller then reports every file as truncated. */
async function readPatches(
  git: ToolRunner,
  cwd: string,
  trees: TreePair,
  options: DiffOptions,
): Promise<string[] | null> {
  try {
    const result = await git.run(["diff", ...diffFlags(options), "--patch", trees.from, trees.to], {
      cwd,
    });
    return splitPatches(result.stdout);
  } catch (error) {
    if (error instanceof GitOutputTooLargeError) return null;
    throw error;
  }
}
