import type { Diff } from "@chorus/core";

import type { DiffOptions, DiffStat } from "@/domain/git/workspaceGit.js";

import {
  buildDiff,
  DEFAULT_PATCH_LIMITS,
  parseDiffSummary,
  splitPatches,
  type DiffEntry,
} from "./diffParser.js";
import { GitOutputTooLargeError } from "./gitError.js";
import { resolveTree } from "./gitRefs.js";
import type { ToolRunner } from "./gitRunner.js";
import { snapshotTree } from "./gitSnapshots.js";

const WORKTREE = "worktree";
const DIFF_FLAGS = ["--no-color", "--no-ext-diff", "--no-textconv", "-M"];

export async function diffTrees(
  git: ToolRunner,
  cwd: string,
  from: string,
  to: string,
  options: DiffOptions = {},
): Promise<Diff> {
  const trees = await resolveEnds(git, cwd, from, to);
  const limits = {
    maxFileBytes: options.maxFileBytes ?? DEFAULT_PATCH_LIMITS.maxFileBytes,
    maxTotalBytes: options.maxTotalBytes ?? DEFAULT_PATCH_LIMITS.maxTotalBytes,
  };
  if (trees.from === trees.to) return { baseRef: from, files: [] };
  const entries = await readSummary(git, cwd, trees);
  if (entries.length === 0) return { baseRef: from, files: [] };
  const patches = await readPatches(git, cwd, trees);
  return buildDiff(from, entries, patches, limits);
}

export async function diffTreeStat(
  git: ToolRunner,
  cwd: string,
  from: string,
  to: string,
): Promise<DiffStat> {
  const trees = await resolveEnds(git, cwd, from, to);
  const entries = trees.from === trees.to ? [] : await readSummary(git, cwd, trees);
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

async function readSummary(git: ToolRunner, cwd: string, trees: TreePair): Promise<DiffEntry[]> {
  const result = await git.run(
    ["diff", ...DIFF_FLAGS, "--raw", "--numstat", "-z", trees.from, trees.to],
    { cwd },
  );
  return parseDiffSummary(result.stdout);
}

/** Null when the patch text exceeds the output buffer; the caller then reports every file as truncated. */
async function readPatches(
  git: ToolRunner,
  cwd: string,
  trees: TreePair,
): Promise<string[] | null> {
  try {
    const result = await git.run(["diff", ...DIFF_FLAGS, "--patch", trees.from, trees.to], { cwd });
    return splitPatches(result.stdout);
  } catch (error) {
    if (error instanceof GitOutputTooLargeError) return null;
    throw error;
  }
}
