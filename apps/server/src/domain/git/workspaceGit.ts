import type { Diff, GitStatus, RpcResult } from "@chorus/core";

export interface DiffOptions {
  /** A file's patch longer than this is cut and marked truncated. Default 256 KiB. */
  maxFileBytes?: number;
  /** Patches beyond this many bytes in total are dropped and marked truncated. Default 4 MiB. */
  maxTotalBytes?: number;
  /** Ignores whitespace-only changes, so a reformat does not hide the review. */
  hideWhitespace?: boolean;
}

export interface DiffStat {
  files: number;
  additions: number;
  deletions: number;
}

/** One line of `git log`: the commit, its short id, subject, author and ISO date. */
export interface CommitSummary {
  sha: string;
  shortSha: string;
  subject: string;
  author: string;
  at: string;
}

export type PullRequestState = "open" | "closed" | "all";
export type PullRequestMergeMethod = "merge" | "squash" | "rebase";
export type PullRequestList = RpcResult<"git.listPullRequests">;
export type PullRequestDetailResult = RpcResult<"git.getPullRequest">;

export interface CheckpointOptions {
  /**
   * The checkpoint that is about to be restored. The copy then also has the files that the restore
   * deletes or overwrites although they are ignored by now, which a snapshot leaves out. It fails
   * when one of them is a repository, which no commit can hold.
   */
  beforeRestoring?: string;
}

export interface RemovedLink {
  path: string;
  /** Where it led. Nothing was changed there. */
  target: string;
}

/** What a restore did about links to folders. */
export interface RestoreResult {
  /**
   * Files that stay as they were, because they lie behind a link. Where the checkpoint has nothing in
   * the place of the link, the link is named instead of what is behind it.
   */
  left: string[];
  unlinked: RemovedLink[];
}

export interface WorktreeInfo {
  path: string;
  /** Null for a detached or bare worktree. */
  branch: string | null;
  head: string;
  /** Set for a worktree someone locked, which `removeWorktree` refuses. */
  locked?: true;
  /**
   * Set, and not `locked`, for one that git was stopped in the middle of making, as by a power cut.
   * Files are missing in it, and nobody has worked there.
   */
  halfMade?: true;
  /** Set for a worktree whose folder is gone; it stays registered until it is removed. */
  missing?: true;
}

export type MergeResult = { ok: true; commit: string } | { ok: false; conflicts: string[] };

/** What someone began in a checkout and did not end; "conflict" is unmerged files on their own. */
export type UnfinishedOperation =
  | "merge"
  | "rebase"
  | "git am"
  | "cherry-pick"
  | "revert"
  | "cherry-pick or revert"
  | "bisect"
  | "conflict";

export interface PullRequestOptions {
  title: string;
  body: string;
  draft: boolean;
  base?: string;
}

/** Git as Chorus uses it: status, diffs, checkpoints, worktrees, merging and GitHub pull requests. */
export interface WorkspaceGit {
  isRepository(cwd: string): Promise<boolean>;
  /** Creates a repository in `cwd` so a promoted scratch thread can track its work. */
  initRepository(cwd: string): Promise<void>;
  repositoryRoot(cwd: string): Promise<string>;
  status(cwd: string): Promise<GitStatus>;
  headCommit(cwd: string): Promise<string | null>;
  /**
   * Whether `commit` is `of` itself or one of its ancestors, each a commit, branch or checkpoint
   * name. False when either is not there.
   */
  isAncestor(cwd: string, commit: string, of: string): Promise<boolean>;
  /** The commit at which two commits or branches parted; null when either is not there. */
  mergeBase(cwd: string, one: string, other: string): Promise<string | null>;
  /** Whether a branch, here or as last fetched, or a tag holds the commit checked out in `cwd`. */
  isOnBranch(cwd: string): Promise<boolean>;
  /**
   * Those of `commits`, each a commit or branch, that are `of` itself or one of its ancestors, at the
   * cost of one question for all of them. One that is not there is left out.
   */
  commitsIn(cwd: string, commits: readonly string[], of: string): Promise<string[]>;
  /** Paths that differ from HEAD, untracked ones included; what snapshot() leaves out is not listed. */
  uncommittedPaths(cwd: string): Promise<string[]>;
  /**
   * Folders in `cwd` that are a git repository of their own and hold work no commit or checkpoint of
   * `cwd` can: new ones, ones somebody committed as a mere link, and submodules with changes.
   */
  nestedRepositories(cwd: string): Promise<string[]>;
  /**
   * Tree id of the whole working tree incl. untracked, honouring .gitignore, without touching the
   * real index. A directory that is its own git repository (a nested clone, a `git init`, a
   * worktree placed inside the repository) is left out.
   */
  snapshot(cwd: string): Promise<string>;
  /**
   * Paths at or below `paths` that differ on disk from `commit`, untracked and ignored files
   * included, letter case ignored. `except` entries, which may hold `*`, are left out.
   */
  changedOnDisk(
    cwd: string,
    commit: string,
    paths: readonly string[],
    except: readonly string[],
  ): Promise<string[]>;
  /** Commit of snapshot() stored at refs/chorus/checkpoints/<refName>; returns the commit id. */
  createCheckpoint(
    cwd: string,
    refName: string,
    message: string,
    options?: CheckpointOptions,
  ): Promise<string>;
  /**
   * Working tree becomes exactly the checkpoint: changed and deleted files restored, files
   * created since removed; the real index is left alone. Files the checkpoint's own ignore rules
   * ignored are untouched even when the run edited .gitignore, and a file the run created and then
   * ignored is still removed. Directories that are their own repository are never deleted or
   * written into. Files are written back before the leftovers are deleted.
   *
   * What lies behind a link to a folder, such as an NTFS junction, is somebody else's: it is neither
   * written nor deleted. Only a link that stands where the checkpoint has a file, or a folder of its
   * own with files, is taken away itself; any other stays. The result names both.
   */
  restoreCheckpoint(cwd: string, refName: string): Promise<RestoreResult>;
  /**
   * Deletes these files, named from the root of the working tree, and the folders that leaves empty.
   * What lies behind a link stays, because it is somebody else's. Tries all of them before it throws.
   */
  deleteFiles(cwd: string, paths: readonly string[]): Promise<void>;
  /** Deletes the checkpoint called `name` and those below it (`name/...`); returns their names. */
  deleteCheckpoints(cwd: string, name: string): Promise<string[]>;
  /** Every checkpoint in the repository, whichever project or thread it belongs to. */
  listCheckpoints(cwd: string): Promise<{ name: string; createdAtMs: number }[]>;
  /** Deletes exactly these checkpoints, all of them or, when it throws, none. */
  dropCheckpoints(cwd: string, names: readonly string[]): Promise<void>;
  /** from/to: commits, trees or checkpoint refs; "worktree" is a fresh snapshot. */
  diff(cwd: string, from: string, to: string | "worktree", options?: DiffOptions): Promise<Diff>;
  /** Newest first, at most `limit` commits; an empty repository lists nothing. */
  listCommits(cwd: string, limit: number): Promise<CommitSummary[]>;
  /** Merge base with the upstream, `origin/HEAD`, or `main`/`master`; null when none is found. */
  baseBranchRef(cwd: string): Promise<string | null>;
  diffStat(cwd: string, from: string, to: string | "worktree"): Promise<DiffStat>;
  /**
   * The new branch is cut from baseRef and tracks nothing, even when baseRef is a remote branch.
   * Branch names built with `branchNameFor` are capped at 60 characters in total: the suffix is
   * kept whole first (up to 41 characters for `thread` and 43 for `team` and `task`, so a
   * 36-character UUID always fits) and the slug is trimmed to the remaining room (at least 4
   * characters, falling back to "work").
   * With `existingBranch`, the worktree checks out that branch as it is (no `-b`, no `baseRef`);
   * a commit id there checks out detached and creates no branch.
   */
  createWorktree(
    repoCwd: string,
    options: { path: string; branch: string; baseRef: string; existingBranch?: boolean },
  ): Promise<void>;
  /**
   * Moves a worktree to `aside`, a path on the same disk where nothing is yet, and forgets it, so its
   * branch is free again. Ignored files move along; what is at `aside` afterwards is a plain folder
   * for the caller to delete. Refuses, and leaves everything as it was, while the worktree has a
   * change, an untracked file, a repository of its own, a submodule or a lock, and with a
   * ConflictError whose message says why when it has changes or a program keeps it open.
   */
  setAsideCleanWorktree(repoCwd: string, path: string, aside: string): Promise<void>;
  /**
   * Removes a worktree with all that is in it, or only its record when the folder is gone. Refuses a
   * folder that is there without its `.git` file. Records of other worktrees stay. What a program has
   * open may still be there afterwards; it is deleted when that program ends.
   */
  removeWorktree(repoCwd: string, path: string): Promise<void>;
  /** A locked worktree is refused by `removeWorktree`, until someone unlocks it. */
  lockWorktree(repoCwd: string, path: string, reason: string): Promise<void>;
  listWorktrees(repoCwd: string): Promise<WorktreeInfo[]>;
  /** Stage everything, commit, return the id; ConflictError when nothing to commit. */
  commitAll(cwd: string, message: string): Promise<string>;
  /** The git operation left half done in `cwd`, whoever began it; null when there is none. */
  unfinishedOperation(cwd: string): Promise<UnfinishedOperation | null>;
  /**
   * --no-ff; on conflict the merge stays in progress for a resolver. Conflicts are only reported
   * for a merge this call began: one that git refused to begin throws and changes nothing.
   */
  merge(cwd: string, branch: string, message: string): Promise<MergeResult>;
  abortMerge(cwd: string): Promise<void>;
  /**
   * Discards uncommitted tracked edits and untracked files back to HEAD (for stage retries). With
   * `to`, the folder is first put back on that branch and the branch on that commit; a branch that
   * is gone is made again there.
   */
  resetWorktreeClean?(cwd: string, to?: { branch: string; commit: string }): Promise<void>;
  branches(cwd: string): Promise<{ current: string | null; branches: string[] }>;
  /**
   * Deletes those of `branches` whose every commit is in `into`, the branch checked out in `cwd`.
   * One with other commits, or checked out in a worktree, stays.
   */
  deleteMergedBranches(cwd: string, branches: readonly string[], into: string): Promise<void>;
  /**
   * Pushes only the current branch, whatever push.default says, and only to a remote branch of the
   * same name. An upstream is reused when it is that same-named branch; otherwise the push sets
   * origin/<branch> as the upstream, so a branch cut from origin/main never moves origin/main.
   */
  push(cwd: string): Promise<void>;
  /** gh installed, gh auth status ok, origin is a GitHub remote. */
  canOpenPullRequest(cwd: string): Promise<boolean>;
  openPullRequest(cwd: string, options: PullRequestOptions): Promise<{ url: string }>;
  /**
   * Pull requests for the repository. When `gh` is missing, signed out, or `origin` is not GitHub,
   * answers `{ available: false, reason, items: [] }` instead of failing.
   */
  listPullRequests(cwd: string, state: PullRequestState): Promise<PullRequestList>;
  /** The full detail, with the patch parsed into diff files; a provider error when unavailable. */
  getPullRequest(cwd: string, number: number): Promise<PullRequestDetailResult>;
  commentPullRequest(cwd: string, number: number, body: string): Promise<{ ok: true }>;
  mergePullRequest(
    cwd: string,
    number: number,
    method: PullRequestMergeMethod,
  ): Promise<{ ok: true }>;
}
