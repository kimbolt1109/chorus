import type { Diff, GitStatus } from "@chorus/core";

export interface DiffOptions {
  /** A file's patch longer than this is cut and marked truncated. Default 256 KiB. */
  maxFileBytes?: number;
  /** Patches beyond this many bytes in total are dropped and marked truncated. Default 4 MiB. */
  maxTotalBytes?: number;
}

export interface DiffStat {
  files: number;
  additions: number;
  deletions: number;
}

export interface WorktreeInfo {
  path: string;
  /** Null for a detached or bare worktree. */
  branch: string | null;
  head: string;
}

export type MergeResult = { ok: true; commit: string } | { ok: false; conflicts: string[] };

export interface PullRequestOptions {
  title: string;
  body: string;
  draft: boolean;
  base?: string;
}

/** Git as Chorus uses it: status, diffs, checkpoints, worktrees, merging and GitHub pull requests. */
export interface WorkspaceGit {
  isRepository(cwd: string): Promise<boolean>;
  repositoryRoot(cwd: string): Promise<string>;
  status(cwd: string): Promise<GitStatus>;
  headCommit(cwd: string): Promise<string | null>;
  /**
   * Tree id of the whole working tree incl. untracked, honouring .gitignore, without touching the
   * real index. A directory that is its own git repository (a nested clone, a `git init`, a
   * worktree placed inside the repository) is left out.
   */
  snapshot(cwd: string): Promise<string>;
  /** Commit of snapshot() stored at refs/chorus/checkpoints/<refName>; returns the commit id. */
  createCheckpoint(cwd: string, refName: string, message: string): Promise<string>;
  /**
   * Working tree becomes exactly the checkpoint: changed and deleted files restored, files
   * created since removed; the real index is left alone. Files the checkpoint's own ignore rules
   * ignored are untouched even when the run edited .gitignore, and a file the run created and then
   * ignored is still removed. Directories that are their own repository are never deleted or
   * written into. Files are written back before the leftovers are deleted.
   */
  restoreCheckpoint(cwd: string, refName: string): Promise<void>;
  deleteCheckpoints(cwd: string, prefix: string): Promise<number>;
  /** from/to: commits, trees or checkpoint refs; "worktree" is a fresh snapshot. */
  diff(cwd: string, from: string, to: string | "worktree", options?: DiffOptions): Promise<Diff>;
  diffStat(cwd: string, from: string, to: string | "worktree"): Promise<DiffStat>;
  createWorktree(
    repoCwd: string,
    options: { path: string; branch: string; baseRef: string },
  ): Promise<void>;
  /** Force, then prune. */
  removeWorktree(repoCwd: string, path: string): Promise<void>;
  listWorktrees(repoCwd: string): Promise<WorktreeInfo[]>;
  /** Stage everything, commit, return the id; ConflictError when nothing to commit. */
  commitAll(cwd: string, message: string): Promise<string>;
  /** --no-ff; on conflict the merge stays in progress for a resolver. */
  merge(cwd: string, branch: string, message: string): Promise<MergeResult>;
  abortMerge(cwd: string): Promise<void>;
  branches(cwd: string): Promise<{ current: string | null; branches: string[] }>;
  /** Pushes only the current branch, whatever push.default says; sets upstream to origin/<branch> on the first push. */
  push(cwd: string): Promise<void>;
  /** gh installed, gh auth status ok, origin is a GitHub remote. */
  canOpenPullRequest(cwd: string): Promise<boolean>;
  openPullRequest(cwd: string, options: PullRequestOptions): Promise<{ url: string }>;
}
