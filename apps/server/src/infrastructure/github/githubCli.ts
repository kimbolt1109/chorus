import { AppError, ProviderError, ValidationError, type RpcResult } from "@chorus/core";
import { z } from "zod";

import type {
  PullRequestMergeMethod,
  PullRequestOptions,
  PullRequestState,
} from "@/domain/git/workspaceGit.js";

import { GitError } from "@/infrastructure/git-core/gitError.js";
import type { ToolRunner } from "@/infrastructure/git-core/gitRunner.js";
import { parsePatchFiles } from "@/infrastructure/git-parsing/diffParser.js";

const GITHUB_HOST = "github.com";
const AUTH_CACHE_MS = 60_000;
const AUTH_TIMEOUT_MS = 20_000;
const CREATE_TIMEOUT_MS = 120_000;
const LIST_TIMEOUT_MS = 60_000;
const VIEW_TIMEOUT_MS = 60_000;
const DIFF_TIMEOUT_MS = 120_000;
const COMMENT_TIMEOUT_MS = 60_000;
const MERGE_TIMEOUT_MS = 180_000;
const LIST_LIMIT = 30;
const LIST_FIELDS = "number,title,state,isDraft,url,headRefName,baseRefName,author,updatedAt";
const VIEW_FIELDS = `${LIST_FIELDS},body,mergeable,additions,deletions,changedFiles,statusCheckRollup,comments,commits`;
const GH_ENV = { GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", NO_COLOR: "1" };
const REMOTE_HOST = /^(?:[a-z][a-z0-9+.-]*:\/\/)?(?:[^@/]+@)?([^/:]+)[:/]/i;

const GhAuthorSchema = z
  .object({ login: z.string().nullish(), name: z.string().nullish() })
  .nullish();
const GhSummarySchema = z.object({
  number: z.number().int().positive(),
  title: z.string(),
  state: z.string(),
  isDraft: z.boolean().nullish(),
  url: z.string(),
  headRefName: z.string(),
  baseRefName: z.string(),
  author: GhAuthorSchema,
  updatedAt: z.string(),
});
const GhCheckSchema = z.object({
  name: z.string().nullish(),
  context: z.string().nullish(),
  status: z.string().nullish(),
  state: z.string().nullish(),
  conclusion: z.string().nullish(),
  detailsUrl: z.string().nullish(),
  targetUrl: z.string().nullish(),
});
const GhCommentSchema = z.object({
  id: z.union([z.string(), z.number()]),
  author: GhAuthorSchema,
  body: z.string(),
  createdAt: z.string().nullish(),
  path: z.string().nullish(),
  line: z.number().int().nullish(),
});
const GhCommitSchema = z.object({
  oid: z.string().nullish(),
  sha: z.string().nullish(),
  messageHeadline: z.string().nullish(),
  message: z.string().nullish(),
  authors: z.array(GhAuthorSchema).nullish(),
  author: GhAuthorSchema,
});
const GhDetailSchema = GhSummarySchema.extend({
  body: z.string().nullish(),
  mergeable: z.string().nullish(),
  additions: z.number().int().nonnegative().nullish(),
  deletions: z.number().int().nonnegative().nullish(),
  changedFiles: z.number().int().nonnegative().nullish(),
  statusCheckRollup: z.array(GhCheckSchema).nullish(),
  comments: z.array(GhCommentSchema).nullish(),
  commits: z.array(GhCommitSchema).nullish(),
});
const GhListSchema = z.array(GhSummarySchema);

export interface GithubCli {
  canOpenPullRequest(cwd: string): Promise<boolean>;
  openPullRequest(cwd: string, options: PullRequestOptions): Promise<{ url: string }>;
  listPullRequests(
    cwd: string,
    state: PullRequestState,
  ): Promise<RpcResult<"git.listPullRequests">>;
  getPullRequest(cwd: string, number: number): Promise<RpcResult<"git.getPullRequest">>;
  commentPullRequest(cwd: string, number: number, body: string): Promise<{ ok: true }>;
  mergePullRequest(
    cwd: string,
    number: number,
    method: PullRequestMergeMethod,
  ): Promise<{ ok: true }>;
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

  /** Null when pull requests work here, otherwise the reason they do not. */
  async function unavailableReason(cwd: string): Promise<string | null> {
    if (deps.gh.resolve() === null) return "gh is not installed";
    if (!(await originIsGithub(cwd))) return "The repository has no GitHub origin";
    try {
      return (await isSignedIn(cwd)) ? null : "gh is not signed in";
    } catch (error) {
      if (error instanceof GitError) return "gh could not be started";
      throw error;
    }
  }

  async function requireAvailable(cwd: string): Promise<void> {
    const reason = await unavailableReason(cwd);
    if (reason !== null) throw providerFailure(reason);
  }

  /** `gh pr diff` fails for a pull request without changes or over the size cap; degrade to no files. */
  async function readPullRequestFiles(cwd: string, number: number) {
    try {
      const result = await deps.gh.run(["pr", "diff", String(number)], {
        cwd,
        env: GH_ENV,
        okCodes: "any",
        timeoutMs: DIFF_TIMEOUT_MS,
      });
      return result.code === 0 ? parsePatchFiles(result.stdout) : [];
    } catch (error) {
      if (error instanceof GitError) return [];
      throw error;
    }
  }

  return {
    async canOpenPullRequest(cwd) {
      try {
        return (await unavailableReason(cwd)) === null;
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
    async listPullRequests(cwd, state) {
      try {
        const reason = await unavailableReason(cwd);
        if (reason !== null) return { available: false, reason, items: [] };
        const result = await deps.gh.run(
          ["pr", "list", `--state=${state}`, `--limit=${LIST_LIMIT}`, `--json=${LIST_FIELDS}`],
          { cwd, env: GH_ENV, timeoutMs: LIST_TIMEOUT_MS },
        );
        const items = parseGh(GhListSchema, result.stdout, "pull request list", "list").map(
          toSummary,
        );
        return { available: true, reason: null, items };
      } catch (error) {
        if (error instanceof AppError || error instanceof GitError) {
          return { available: false, reason: reasonOf(error), items: [] };
        }
        throw error;
      }
    },
    async getPullRequest(cwd, number) {
      await requireAvailable(cwd);
      const view = await deps.gh.run(["pr", "view", String(number), `--json=${VIEW_FIELDS}`], {
        cwd,
        env: GH_ENV,
        timeoutMs: VIEW_TIMEOUT_MS,
      });
      const detail = parseGh(GhDetailSchema, view.stdout, "pull request", "view");
      const files = await readPullRequestFiles(cwd, number);
      return {
        ...toSummary(detail),
        body: detail.body ?? "",
        mergeable: detail.mergeable ?? null,
        additions: detail.additions ?? 0,
        deletions: detail.deletions ?? 0,
        changedFiles: detail.changedFiles ?? files.length,
        checks: (detail.statusCheckRollup ?? []).map((check) => ({
          name: check.name ?? check.context ?? "check",
          status: normalizeLower(check.status) ?? "completed",
          conclusion: normalizeLower(check.conclusion) ?? normalizeLower(check.state) ?? null,
          url: check.detailsUrl ?? check.targetUrl ?? null,
        })),
        comments: (detail.comments ?? []).map((comment) => ({
          id: String(comment.id),
          author: authorName(comment.author, "ghost"),
          body: comment.body,
          createdAt: comment.createdAt ?? "",
          path: comment.path ?? null,
          line: comment.line ?? null,
        })),
        commits: (detail.commits ?? []).map((commit) => ({
          sha: commit.oid ?? commit.sha ?? "",
          message: commit.messageHeadline ?? commit.message ?? "",
          author: authorName(commit.authors?.[0] ?? commit.author, ""),
        })),
        files,
      };
    },
    async commentPullRequest(cwd, number, body) {
      if (body.trim() === "") throw new ValidationError("A comment needs a body");
      await requireAvailable(cwd);
      await deps.gh.run(["pr", "comment", String(number), `--body=${body}`], {
        cwd,
        env: GH_ENV,
        timeoutMs: COMMENT_TIMEOUT_MS,
      });
      return { ok: true };
    },
    async mergePullRequest(cwd, number, method) {
      await requireAvailable(cwd);
      await deps.gh.run(["pr", "merge", String(number), `--${method}`], {
        cwd,
        env: GH_ENV,
        timeoutMs: MERGE_TIMEOUT_MS,
      });
      return { ok: true };
    },
  };
}

function toSummary(value: z.infer<typeof GhSummarySchema>) {
  return {
    number: value.number,
    title: value.title,
    state: normalizeLower(value.state) ?? "open",
    draft: value.isDraft ?? false,
    url: value.url,
    headRefName: value.headRefName,
    baseRefName: value.baseRefName,
    author: authorName(value.author, "ghost"),
    updatedAt: value.updatedAt,
  };
}

function normalizeLower(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim().toLowerCase();
  return trimmed === "" ? null : trimmed;
}

function authorName(author: z.infer<typeof GhAuthorSchema>, fallback: string): string {
  const login = author?.login?.trim();
  if (login !== undefined && login !== "") return login;
  const name = author?.name?.trim();
  if (name !== undefined && name !== "") return name;
  return fallback;
}

function parseGh<T>(schema: z.ZodType<T>, stdout: string, what: string, command: string): T {
  let value: unknown;
  try {
    value = JSON.parse(stdout);
  } catch {
    throw providerFailure(`gh ${command} printed invalid ${what} JSON`);
  }
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw providerFailure(`gh ${command} printed unexpected ${what} JSON`);
  return parsed.data;
}

function providerFailure(message: string): ProviderError {
  return new ProviderError({ class: "provider_error", message, retryable: false });
}

function reasonOf(error: unknown): string {
  if (error instanceof ProviderError) return error.message;
  if (error instanceof GitError) return "gh could not read the pull requests";
  return "Pull requests are unavailable";
}
