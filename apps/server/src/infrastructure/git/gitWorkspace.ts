import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import { DeletedWorktrees } from "@/domain/threads/deletedWorktrees.js";
import {
  headCommit,
  initRepository,
  isRepository,
  repositoryRoot,
} from "@/infrastructure/git-core/gitRepository.js";
import { createToolRunners, type ToolRunnerSetDeps } from "@/infrastructure/git-core/gitTools.js";
import {
  createCheckpoint,
  deleteCheckpoints,
  dropCheckpoints,
  listCheckpoints,
} from "@/infrastructure/git-snapshots/gitCheckpoints.js";
import { diffTreeStat, diffTrees } from "@/infrastructure/git-snapshots/gitDiffs.js";
import { deleteFiles, restoreCheckpoint } from "@/infrastructure/git-snapshots/gitRestore.js";
import { changedOnDisk, snapshotTree } from "@/infrastructure/git-snapshots/gitSnapshots.js";
import { createGithubCli } from "@/infrastructure/github/githubCli.js";
import { getLogger } from "@/lib/logger.js";

import {
  deleteMergedBranches,
  isOnBranch,
  listBranches,
  pushCurrentBranch,
} from "./gitBranches.js";
import {
  abortMerge,
  baseBranchRef,
  commitAll,
  commitsIn,
  isAncestor,
  listCommits,
  mergeBase,
  mergeBranch,
  nestedRepositories,
  resetWorktreeClean,
  uncommittedPaths,
  unfinishedOperation,
} from "./gitCommits.js";
import { readStatus } from "./gitStatus.js";
import {
  createWorktree,
  listWorktrees,
  lockWorktree,
  removeWorktree,
  setAsideCleanWorktree,
} from "./gitWorktrees.js";
import { withWorktreeTurns } from "./worktreeTurns.js";

export interface GitWorkspaceDeps extends ToolRunnerSetDeps {
  /** Holds the worktrees Uriel makes. Without it, what git cannot delete of a worktree stays. */
  worktreesDir?: string;
}

export function createGitWorkspace(deps: GitWorkspaceDeps): WorkspaceGit {
  const { git, gh } = createToolRunners(deps);
  const github = createGithubCli({ git, gh });
  const worktrees = withWorktreeTurns(git);
  const deleted =
    deps.worktreesDir === undefined
      ? undefined
      : new DeletedWorktrees(deps.worktreesDir, getLogger("git.worktrees"));

  return {
    isRepository: (cwd) => isRepository(git, cwd),
    initRepository: (cwd) => initRepository(git, cwd),
    repositoryRoot: (cwd) => repositoryRoot(git, cwd),
    status: (cwd) => readStatus(git, cwd, () => github.canOpenPullRequest(cwd)),
    headCommit: (cwd) => headCommit(git, cwd),
    isAncestor: (cwd, commit, of) => isAncestor(git, cwd, commit, of),
    mergeBase: (cwd, one, other) => mergeBase(git, cwd, one, other),
    isOnBranch: (cwd) => isOnBranch(worktrees, cwd),
    commitsIn: (cwd, commits, of) => commitsIn(git, cwd, commits, of),
    uncommittedPaths: (cwd) => uncommittedPaths(git, cwd),
    nestedRepositories: (cwd) => nestedRepositories(git, cwd),
    snapshot: (cwd) => snapshotTree(git, cwd),
    changedOnDisk: (cwd, commit, paths, except) => changedOnDisk(git, cwd, commit, paths, except),
    createCheckpoint: (cwd, refName, message, options) =>
      createCheckpoint(git, cwd, refName, message, options),
    restoreCheckpoint: (cwd, refName) => restoreCheckpoint(git, cwd, refName),
    deleteFiles: (cwd, paths) => deleteFiles(git, cwd, paths),
    deleteCheckpoints: (cwd, name) => deleteCheckpoints(git, cwd, name),
    listCheckpoints: (cwd) => listCheckpoints(git, cwd),
    dropCheckpoints: (cwd, names) => dropCheckpoints(git, cwd, names),
    diff: (cwd, from, to, options) => diffTrees(git, cwd, from, to, options),
    listCommits: (cwd, limit) => listCommits(git, cwd, limit),
    baseBranchRef: (cwd) => baseBranchRef(git, cwd),
    diffStat: (cwd, from, to) => diffTreeStat(git, cwd, from, to),
    createWorktree: (repoCwd, options) => createWorktree(worktrees, repoCwd, options),
    setAsideCleanWorktree: (repoCwd, path, aside) =>
      setAsideCleanWorktree(worktrees, repoCwd, path, aside),
    removeWorktree: (repoCwd, path) => removeWorktree(worktrees, repoCwd, path, deleted),
    lockWorktree: (repoCwd, path, reason) => lockWorktree(worktrees, repoCwd, path, reason),
    listWorktrees: (repoCwd) => listWorktrees(worktrees, repoCwd),
    commitAll: (cwd, message) => commitAll(git, cwd, message),
    merge: (cwd, branch, message) => mergeBranch(git, cwd, branch, message),
    abortMerge: (cwd) => abortMerge(git, cwd),
    unfinishedOperation: (cwd) => unfinishedOperation(git, cwd),
    resetWorktreeClean: (cwd, to) => resetWorktreeClean(git, cwd, to),
    branches: (cwd) => listBranches(git, cwd),
    deleteMergedBranches: (cwd, branches, into) =>
      deleteMergedBranches(worktrees, cwd, branches, into),
    push: (cwd) => pushCurrentBranch(git, cwd),
    canOpenPullRequest: (cwd) => github.canOpenPullRequest(cwd),
    openPullRequest: (cwd, options) => github.openPullRequest(cwd, options),
    listPullRequests: (cwd, state) => github.listPullRequests(cwd, state),
    getPullRequest: (cwd, number) => github.getPullRequest(cwd, number),
    commentPullRequest: (cwd, number, body) => github.commentPullRequest(cwd, number, body),
    mergePullRequest: (cwd, number, method) => github.mergePullRequest(cwd, number, method),
  };
}
