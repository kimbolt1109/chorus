import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { createGitWorkspace } from "@/infrastructure/git/gitWorkspace.js";
import { findOnPath } from "@/infrastructure/process/findExecutable.js";
import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";

const EMPTY_CONFIG = join(tmpdir(), "chorus-test-empty-gitconfig");
const created: string[] = [];

/** The calling process's environment minus the user's git configuration, so tests see git's defaults. */
export function hermeticEnv(): Record<string, string | undefined> {
  writeFileSync(EMPTY_CONFIG, "");
  return {
    ...process.env,
    GIT_CONFIG_GLOBAL: EMPTY_CONFIG,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: undefined,
    GIT_AUTHOR_EMAIL: undefined,
    GIT_COMMITTER_NAME: undefined,
    GIT_COMMITTER_EMAIL: undefined,
  };
}

export function gitPathForTests(): string {
  const path = findOnPath(["git"], { env: process.env });
  if (path === null) throw new Error("git is not installed; the git tests need it");
  return path;
}

export function createWorkspaceForTests(options: { worktreesDir?: string } = {}): WorkspaceGit {
  return createGitWorkspace({ env: hermeticEnv(), gitPath: gitPathForTests(), ...options });
}

export interface TempRepo {
  /** Absolute, symlink-resolved path; its name contains a space. */
  readonly dir: string;
  /** Runs git in the repository (or `cwd` inside it) and returns trimmed stdout. */
  git(...args: string[]): string;
  gitIn(cwd: string, ...args: string[]): string;
  write(path: string, content: string | Buffer): void;
  read(path: string): string;
  readBytes(path: string): Buffer;
  exists(path: string): boolean;
  remove(path: string): void;
  /** Stages everything and commits; returns the commit id. */
  commit(message: string): string;
}

export function createTempDir(name = "chorus tmp "): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), name)));
  created.push(dir);
  return dir;
}

export function removeTempDirs(): void {
  for (const dir of created.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

/** A repository on branch main with a local identity, in a directory whose name contains a space. */
export function createRepo(options: { initialCommit?: boolean } = {}): TempRepo {
  const dir = createTempDir("chorus git repo ");
  const repo = repoAt(dir);
  repo.git("init", "--quiet", "--initial-branch=main");
  repo.git("config", "user.name", "Test User");
  repo.git("config", "user.email", "test@example.com");
  repo.git("config", "core.autocrlf", "false");
  if (options.initialCommit !== false) {
    repo.write("README.md", "# readme\n");
    repo.commit("initial");
  }
  return repo;
}

/** A repository of its own at `path` inside `parent`'s working tree; with one commit unless `commit` is false. */
export function createNestedRepo(
  parent: TempRepo,
  path: string,
  options: { commit?: boolean } = {},
): TempRepo {
  const dir = join(parent.dir, path);
  mkdirSync(dir, { recursive: true });
  const nested = repoAt(dir);
  nested.git("init", "--quiet", "--initial-branch=main");
  nested.git("config", "user.name", "Nested User");
  nested.git("config", "user.email", "nested@example.com");
  nested.git("config", "core.autocrlf", "false");
  if (options.commit !== false) {
    nested.write("inner.txt", "inner\n");
    nested.commit("nested initial");
  }
  return nested;
}

/** An empty bare repository usable as `origin`. */
export function createBareRemote(): string {
  const dir = createTempDir("chorus git remote ");
  runGit(dir, ["init", "--quiet", "--bare", "--initial-branch=main"]);
  return dir;
}

export function repoAt(dir: string): TempRepo {
  const repo: TempRepo = {
    dir,
    git: (...args) => runGit(dir, args),
    gitIn: (cwd, ...args) => runGit(cwd, args),
    write(path, content) {
      const file = join(dir, path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, content);
    },
    read: (path) => readFileSync(join(dir, path), "utf8"),
    readBytes: (path) => readFileSync(join(dir, path)),
    exists: (path) => existsSync(join(dir, path)),
    remove: (path) => rmSync(join(dir, path), { recursive: true, force: true }),
    commit(message) {
      repo.git("add", "-A");
      repo.git("commit", "--quiet", "--message", message);
      return repo.git("rev-parse", "HEAD");
    },
  };
  return repo;
}

function runGit(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    env: Object.fromEntries(
      Object.entries(hermeticEnv()).filter(
        (entry): entry is [string, string] => entry[1] !== undefined,
      ),
    ),
    encoding: "utf8",
    windowsHide: true,
  }).trim();
}
