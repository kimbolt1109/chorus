import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { CompareError } from "./errors.mjs";

const MAX_OUTPUT = 512 * 1024 * 1024;
const SUBMODULE = "160000";
/** Variables that point git at another repository than the one it is started in. */
export const GIT_PLACE_VARIABLES = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_COMMON_DIR",
  "GIT_NAMESPACE",
  "GIT_PREFIX",
];

function runGit(cwd, args, { env = {}, encoding = "utf8" } = {}) {
  const inherited = { ...process.env };
  for (const name of GIT_PLACE_VARIABLES) delete inherited[name];
  try {
    return execFileSync("git", args, {
      cwd,
      env: { ...inherited, GIT_TERMINAL_PROMPT: "0", ...env },
      encoding,
      windowsHide: true,
      maxBuffer: MAX_OUTPUT,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error) {
    const reason = String(error.stderr ?? "").trim() || error.message;
    throw new CompareError(`git ${args[0]} failed in ${cwd}: ${reason}`);
  }
}

export function git(cwd, ...args) {
  return runGit(cwd, args).trim();
}

/** The top folder of the repository around `dir`, or null outside one. */
export function repositoryRoot(dir) {
  try {
    return git(dir, "rev-parse", "--show-toplevel");
  } catch {
    return null;
  }
}

/** Every checkout of the repository: each one would show an agent the later commits. */
export function checkoutsOf(repo) {
  return git(repo, "worktree", "list", "--porcelain")
    .split("\n")
    .filter((line) => line.startsWith("worktree "))
    .map((line) => line.slice("worktree ".length).trim());
}

export function remotesOf(repo) {
  return git(repo, "remote", "-v")
    .split("\n")
    .flatMap((line) => line.split(/\s+/)[1] ?? [])
    .filter((url) => url !== "");
}

export function resolveCommit(repo, revision) {
  try {
    return git(repo, "rev-parse", "--verify", "--quiet", `${revision}^{commit}`);
  } catch {
    throw new CompareError(`There is no commit "${revision}" in ${repo}.`);
  }
}

/** Why a commit cannot be copied, or null. A copy has no remote to get the missing parts from. */
export function copyProblem(repo, commit) {
  const entries = git(repo, "ls-tree", "-r", commit).split("\n");
  if (entries.some((entry) => entry.startsWith(SUBMODULE))) return "it has submodules";
  const usesLfs = entries
    .map((entry) => entry.split("\t"))
    .filter(([, path = ""]) => /(^|\/)\.gitattributes$/.test(path))
    .some(([details]) => git(repo, "cat-file", "blob", details.split(" ")[2]).includes("lfs"));
  return usesLfs ? "it keeps files in Git LFS" : null;
}

/**
 * Writes the files of a commit or tree into a new folder without touching the repository: git gets
 * an index of its own, so neither the owner's index nor their checkout changes.
 */
export function exportTree(repo, tree, target) {
  mkdirSync(target, { recursive: true });
  withTemporaryIndex((index) => {
    const env = {
      GIT_DIR: git(repo, "rev-parse", "--absolute-git-dir"),
      GIT_WORK_TREE: target,
      GIT_INDEX_FILE: index,
    };
    runGit(target, ["read-tree", tree], { env });
    runGit(target, ["checkout-index", "--all", "--quiet"], { env });
  });
}

/** The same files as a project of its own with one commit, no remote and no history. */
export function createCopy(repo, tree, target) {
  exportTree(repo, tree, target);
  git(target, "init", "--quiet", "--template=", "--initial-branch=main");
  git(target, "config", "user.name", "Developer");
  git(target, "config", "user.email", "developer@localhost");
  git(target, "config", "commit.gpgsign", "false");
  git(target, "add", "--all", "--force");
  commitAll(target);
}

/** Puts what the setup changed into the one commit, so that both sides start from a clean checkout. */
export function foldIntoFirstCommit(copy) {
  if (git(copy, "status", "--porcelain") === "") return;
  git(copy, "add", "--all");
  commitAll(copy, "--amend");
}

function commitAll(copy, ...options) {
  const message = ["--quiet", "--allow-empty", "--no-verify", "--message", "Start"];
  git(copy, "commit", ...options, ...message);
}

/** The tree of everything in the checkout, committed or not, but for the files git ignores. */
export function treeOfCheckout(copy) {
  return withTemporaryIndex((index) => {
    const env = { GIT_INDEX_FILE: index };
    runGit(copy, ["read-tree", "HEAD"], { env });
    runGit(copy, ["add", "--all"], { env });
    return runGit(copy, ["write-tree"], { env }).trim();
  });
}

export function treeOf(copy, revision) {
  return git(copy, "rev-parse", "--verify", `${revision}^{tree}`);
}

/** The bytes of a file in a commit, or null when it is not there. */
export function fileInCommit(repo, commit, path) {
  try {
    return runGit(repo, ["cat-file", "blob", `${commit}:${path}`], { encoding: "buffer" });
  } catch {
    return null;
  }
}

/** Paths that differ between two commits, with whether the later one still has them. */
export function changedFiles(repo, from, to) {
  const fields = runGit(repo, ["diff", "--name-status", "--no-renames", "-z", from, to]).split(
    "\0",
  );
  const changes = [];
  for (let at = 0; at + 1 < fields.length; at += 2) {
    changes.push({ path: fields[at + 1], isDeleted: fields[at] === "D" });
  }
  return changes;
}

function withTemporaryIndex(use) {
  const dir = mkdtempSync(join(tmpdir(), "ix-"));
  try {
    return use(join(dir, "index"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
