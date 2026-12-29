import { requestLimitMs } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { fakeToolRunner } from "@tests/support/fakeToolRunner.js";

import { pushCurrentBranch } from "@/infrastructure/git/gitBranches.js";
import { commitAll } from "@/infrastructure/git/gitCommits.js";
import { DEFAULT_TIMEOUT_MS } from "@/infrastructure/git-core/gitRunner.js";
import { createGithubCli, type GithubCli } from "@/infrastructure/github/githubCli.js";

const PULL_REQUEST = JSON.stringify({
  number: 1,
  title: "Slow",
  state: "OPEN",
  url: "https://github.com/acme/widgets/pull/1",
  headRefName: "slow",
  baseRefName: "main",
  updatedAt: "2026-12-27T10:00:00Z",
});

/** Git commands that read one small file of the repository, so that they are done at once. */
const INSTANT = new Set(["config", "remote", "rev-parse", "symbolic-ref"]);

/** What the steps of one action may take together, by the limits the server gives them. */
async function longestMs(
  action: (github: GithubCli, git: ReturnType<typeof fakeToolRunner>) => Promise<unknown>,
): Promise<number> {
  const git = fakeToolRunner("git", (args) => ({
    stdout: args[0] === "remote" ? "https://github.com/acme/widgets.git" : "refs/heads/slow",
    // There is something to commit, and no merge is under way.
    code: args.includes("--cached") || args.includes("MERGE_HEAD") ? 1 : 0,
  }));
  const gh = fakeToolRunner("gh", (args) => ({
    stdout:
      args[1] === "create"
        ? "https://github.com/acme/widgets/pull/1"
        : args[1] === "list"
          ? `[${PULL_REQUEST}]`
          : PULL_REQUEST,
  }));
  await action(createGithubCli({ git, gh }), git);
  const limits = [...git.calls, ...gh.calls].map(
    ({ args: [command = ""], options }) =>
      options.timeoutMs ?? (INSTANT.has(command) ? 0 : DEFAULT_TIMEOUT_MS),
  );
  return limits.reduce((sum, limit) => sum + limit, 0);
}

const CWD = "C:/work/widgets";
const push = (_: GithubCli, git: ReturnType<typeof fakeToolRunner>) => pushCurrentBranch(git, CWD);
const openPullRequest = (github: GithubCli) =>
  github.openPullRequest(CWD, { title: "Slow", body: "", draft: false });

describe("how long a client waits, against how long the server may work", () => {
  it.each<[string, Parameters<typeof longestMs>[0]]>([
    [
      "git.commit",
      async (_, git) => {
        // Without a message, the changed files are read first to write one.
        await git.run(["status"], { cwd: CWD });
        await commitAll(git, CWD, "Slow");
      },
    ],
    ["git.push", push],
    ["git.openPullRequest", openPullRequest],
    ["git.listPullRequests", (github) => github.listPullRequests(CWD, "open")],
    ["git.getPullRequest", (github) => github.getPullRequest(CWD, 1)],
    ["git.commentPullRequest", (github) => github.commentPullRequest(CWD, 1, "Looks good")],
    ["git.mergePullRequest", (github) => github.mergePullRequest(CWD, 1, "squash")],
    [
      "teams.finish",
      async (github, git) => {
        await push(github, git);
        await openPullRequest(github);
      },
    ],
  ])("the client outlasts %s", async (method, action) => {
    const serverMs = await longestMs(action);
    expect(serverMs).toBeGreaterThan(30_000);
    expect(requestLimitMs(method)).toBeGreaterThan(serverMs);
  });

  it.each([
    "threads.create",
    "threads.delete",
    "threads.revert",
    "threads.move",
    "threads.recoverWorktree",
    "teams.finish",
    "teams.cancel",
    "teams.assign",
    "teams.retryTask",
    "teams.skipTask",
    "teams.resume",
  ])("the client outlasts one git command that takes all its time in %s", (method) => {
    expect(requestLimitMs(method)).toBeGreaterThan(DEFAULT_TIMEOUT_MS);
  });
});
