import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";

import { createGithubCli } from "./githubCli.js";
import { listBranches, pushCurrentBranch } from "./gitBranches.js";
import { abortMerge, commitAll, mergeBranch } from "./gitCommits.js";
import { diffTreeStat, diffTrees } from "./gitDiffs.js";
import { headCommit, isRepository, readStatus, repositoryRoot } from "./gitRepository.js";
import { createToolRunner } from "./gitRunner.js";
import {
  createCheckpoint,
  deleteCheckpoints,
  restoreCheckpoint,
  snapshotTree,
} from "./gitSnapshots.js";
import { createWorktree, listWorktrees, removeWorktree } from "./gitWorktrees.js";

export interface GitWorkspaceDeps {
  env: Record<string, string | undefined>;
  /** Absolute path of git; looked up on PATH when omitted. */
  gitPath?: string;
  /** Absolute path of gh; looked up on PATH when omitted. */
  ghPath?: string;
}

const GIT_ENV = {
  GIT_TERMINAL_PROMPT: "0",
  GCM_INTERACTIVE: "never",
  LC_ALL: "C",
};
const GIT_BASE_ARGS = ["-c", "core.quotepath=false", "-c", "color.ui=false"];

export function createGitWorkspace(deps: GitWorkspaceDeps): WorkspaceGit {
  const git = createToolRunner("git", {
    env: deps.env,
    path: deps.gitPath,
    extraEnv: GIT_ENV,
    baseArgs: GIT_BASE_ARGS,
  });
  const gh = createToolRunner("gh", {
    env: deps.env,
    path: deps.ghPath,
    extraEnv: { LC_ALL: "C" },
  });
  const github = createGithubCli({ git, gh });

  return {
    isRepository: (cwd) => isRepository(git, cwd),
    repositoryRoot: (cwd) => repositoryRoot(git, cwd),
    status: (cwd) => readStatus(git, cwd, () => github.canOpenPullRequest(cwd)),
    headCommit: (cwd) => headCommit(git, cwd),
    snapshot: (cwd) => snapshotTree(git, cwd),
    createCheckpoint: (cwd, refName, message) => createCheckpoint(git, cwd, refName, message),
    restoreCheckpoint: (cwd, refName) => restoreCheckpoint(git, cwd, refName),
    deleteCheckpoints: (cwd, prefix) => deleteCheckpoints(git, cwd, prefix),
    diff: (cwd, from, to, options) => diffTrees(git, cwd, from, to, options),
    diffStat: (cwd, from, to) => diffTreeStat(git, cwd, from, to),
    createWorktree: (repoCwd, options) => createWorktree(git, repoCwd, options),
    removeWorktree: (repoCwd, path) => removeWorktree(git, repoCwd, path),
    listWorktrees: (repoCwd) => listWorktrees(git, repoCwd),
    commitAll: (cwd, message) => commitAll(git, cwd, message),
    merge: (cwd, branch, message) => mergeBranch(git, cwd, branch, message),
    abortMerge: (cwd) => abortMerge(git, cwd),
    branches: (cwd) => listBranches(git, cwd),
    push: (cwd) => pushCurrentBranch(git, cwd),
    canOpenPullRequest: (cwd) => github.canOpenPullRequest(cwd),
    openPullRequest: (cwd, options) => github.openPullRequest(cwd, options),
  };
}
