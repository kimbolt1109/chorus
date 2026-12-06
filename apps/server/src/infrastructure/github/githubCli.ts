import { ValidationError } from "@chorus/core";

import type { PullRequestOptions } from "@/domain/git/workspaceGit.js";

import { GitError } from "@/infrastructure/git-core/gitError.js";
import type { ToolRunner } from "@/infrastructure/git-core/gitRunner.js";

const GITHUB_HOST = "github.com";
const AUTH_CACHE_MS = 60_000;
const AUTH_TIMEOUT_MS = 20_000;
const CREATE_TIMEOUT_MS = 120_000;
const GH_ENV = { GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", NO_COLOR: "1" };
const REMOTE_HOST = /^(?:[a-z][a-z0-9+.-]*:\/\/)?(?:[^@/]+@)?([^/:]+)[:/]/i;

export interface GithubCli {
  canOpenPullRequest(cwd: string): Promise<boolean>;
  openPullRequest(cwd: string, options: PullRequestOptions): Promise<{ url: string }>;
}

export interface GithubCliDeps {
  git: ToolRunner;
  gh: ToolRunner;
  now?: () => number;
}

/** True for https, ssh and scp-style remotes on github.com. */
export function isGithubRemoteUrl(url: string): boolean {
  const host = REMOTE_HOST.exec(url.trim())?.[1]?.toLowerCase();
  return host === GITHUB_HOST || host === `www.${GITHUB_HOST}`;
}

/** Arguments for `gh pr create`; values use `--flag=value` so none can be read as another flag. */
export function buildPullRequestArgs(options: PullRequestOptions): string[] {
  const args = ["pr", "create", `--title=${options.title}`, `--body=${options.body}`];
  if (options.draft) args.push("--draft");
  if (options.base !== undefined && options.base !== "") args.push(`--base=${options.base}`);
  return args;
}

/** The pull request URL `gh pr create` prints last, or null when there is none. */
export function parsePullRequestUrl(stdout: string): string | null {
  const urls = stdout.match(/https?:\/\/\S+/g);
  return urls?.at(-1) ?? null;
}

export function createGithubCli(deps: GithubCliDeps): GithubCli {
  const now = deps.now ?? Date.now;
  let auth: { signedIn: boolean; checkedAt: number } | null = null;

  async function isSignedIn(cwd: string): Promise<boolean> {
    if (auth !== null && now() - auth.checkedAt < AUTH_CACHE_MS) return auth.signedIn;
    const result = await deps.gh.run(["auth", "status", "--hostname", GITHUB_HOST], {
      cwd,
      env: GH_ENV,
      okCodes: "any",
      timeoutMs: AUTH_TIMEOUT_MS,
    });
    auth = { signedIn: result.code === 0, checkedAt: now() };
    return auth.signedIn;
  }

  async function originIsGithub(cwd: string): Promise<boolean> {
    const result = await deps.git.run(["remote", "get-url", "origin"], { cwd, okCodes: "any" });
    return result.code === 0 && isGithubRemoteUrl(result.stdout);
  }

  return {
    async canOpenPullRequest(cwd) {
      if (deps.gh.resolve() === null) return false;
      if (!(await originIsGithub(cwd))) return false;
      try {
        return await isSignedIn(cwd);
      } catch (error) {
        if (error instanceof GitError) return false;
        throw error;
      }
    },
    async openPullRequest(cwd, options) {
      if (options.title.trim() === "") throw new ValidationError("A pull request needs a title");
      const result = await deps.gh.run(buildPullRequestArgs(options), {
        cwd,
        env: GH_ENV,
        timeoutMs: CREATE_TIMEOUT_MS,
      });
      const url = parsePullRequestUrl(result.stdout);
      if (url === null) {
        throw new GitError("gh did not print a pull request URL", { stderr: result.stderr });
      }
      return { url };
    },
  };
}
