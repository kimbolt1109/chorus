import { ProviderError, ValidationError } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { fakeToolRunner } from "@tests/support/fakeToolRunner.js";

import { GitError } from "@/infrastructure/git-core/gitError.js";
import {
  buildPullRequestArgs,
  createGithubCli,
  isGithubRemoteUrl,
  parsePullRequestUrl,
} from "./githubCli.js";

const GITHUB_ORIGIN = "https://github.com/acme/widgets.git\n";

describe("isGithubRemoteUrl", () => {
  it.each([
    "https://github.com/acme/widgets.git",
    "https://github.com/acme/widgets",
    "https://user:token@github.com/acme/widgets.git",
    "git@github.com:acme/widgets.git",
    "ssh://git@github.com/acme/widgets.git",
    "ssh://git@github.com:22/acme/widgets.git",
    "git://github.com/acme/widgets.git",
    "HTTPS://GitHub.com/acme/widgets",
    "https://www.github.com/acme/widgets",
  ])("accepts %s", (url) => {
    expect(isGithubRemoteUrl(url)).toBe(true);
  });

  it.each([
    "https://gitlab.com/acme/widgets.git",
    "git@bitbucket.org:acme/widgets.git",
    "https://github.com.evil.example/acme/widgets.git",
    "https://example.com/github.com/acme/widgets.git",
    "C:\\repos\\origin.git",
    "/srv/git/origin.git",
    "../origin.git",
    "",
  ])("rejects %s", (url) => {
    expect(isGithubRemoteUrl(url)).toBe(false);
  });
});

describe("buildPullRequestArgs", () => {
  it("passes title and body as --flag=value so they cannot be read as flags", () => {
    expect(buildPullRequestArgs({ title: "--web fix", body: "-b body", draft: false })).toEqual([
      "pr",
      "create",
      "--title=--web fix",
      "--body=-b body",
    ]);
  });

  it("adds --draft and --base only when asked", () => {
    expect(buildPullRequestArgs({ title: "t", body: "", draft: true, base: "develop" })).toEqual([
      "pr",
      "create",
      "--title=t",
      "--body=",
      "--draft",
      "--base=develop",
    ]);
    expect(buildPullRequestArgs({ title: "t", body: "", draft: false, base: "" })).not.toContain(
      "--base=",
    );
  });
});

describe("parsePullRequestUrl", () => {
  it("takes the last URL gh printed", () => {
    expect(
      parsePullRequestUrl("Creating pull request\nhttps://github.com/acme/widgets/pull/12\n"),
    ).toBe("https://github.com/acme/widgets/pull/12");
  });

  it("returns null when there is no URL", () => {
    expect(parsePullRequestUrl("nothing here\n")).toBeNull();
  });
});

describe("canOpenPullRequest", () => {
  it("is false without calling anything when gh is not installed", async () => {
    const git = fakeToolRunner("git", () => ({ stdout: GITHUB_ORIGIN }));
    const gh = fakeToolRunner("gh", () => ({}), false);
    const cli = createGithubCli({ git, gh });
    expect(await cli.canOpenPullRequest("/repo")).toBe(false);
    expect(git.calls).toEqual([]);
    expect(gh.calls).toEqual([]);
  });

  it("is false for a remote that is not GitHub, without asking gh to authenticate", async () => {
    const git = fakeToolRunner("git", () => ({ stdout: "/srv/git/origin.git\n" }));
    const gh = fakeToolRunner("gh", () => ({}));
    expect(await createGithubCli({ git, gh }).canOpenPullRequest("/repo")).toBe(false);
    expect(gh.calls).toEqual([]);
  });

  it("is false when the repository has no origin", async () => {
    const git = fakeToolRunner("git", () => ({
      code: 2,
      stderr: "error: No such remote 'origin'",
    }));
    const gh = fakeToolRunner("gh", () => ({}));
    expect(await createGithubCli({ git, gh }).canOpenPullRequest("/repo")).toBe(false);
  });

  it("is true for a GitHub origin when gh is signed in", async () => {
    const git = fakeToolRunner("git", () => ({ stdout: GITHUB_ORIGIN }));
    const gh = fakeToolRunner("gh", () => ({ code: 0 }));
    expect(await createGithubCli({ git, gh }).canOpenPullRequest("/repo")).toBe(true);
    expect(gh.calls[0]?.args).toEqual(["auth", "status", "--hostname", "github.com"]);
    expect(gh.calls[0]?.options.env).toMatchObject({ GH_PROMPT_DISABLED: "1" });
  });

  it("is false when gh is not signed in", async () => {
    const git = fakeToolRunner("git", () => ({ stdout: GITHUB_ORIGIN }));
    const gh = fakeToolRunner("gh", () => ({ code: 1, stderr: "You are not logged in" }));
    expect(await createGithubCli({ git, gh }).canOpenPullRequest("/repo")).toBe(false);
  });

  it("is false when gh cannot be started", async () => {
    const git = fakeToolRunner("git", () => ({ stdout: GITHUB_ORIGIN }));
    const gh = fakeToolRunner("gh", () => new GitError("gh could not run (ENOENT)"));
    expect(await createGithubCli({ git, gh }).canOpenPullRequest("/repo")).toBe(false);
  });

  it("remembers the sign-in check for a minute", async () => {
    let clock = 1_000;
    const git = fakeToolRunner("git", () => ({ stdout: GITHUB_ORIGIN }));
    const gh = fakeToolRunner("gh", () => ({ code: 0 }));
    const cli = createGithubCli({ git, gh, now: () => clock });

    await cli.canOpenPullRequest("/repo");
    clock += 59_000;
    await cli.canOpenPullRequest("/repo");
    expect(gh.calls).toHaveLength(1);

    clock += 2_000;
    await cli.canOpenPullRequest("/repo");
    expect(gh.calls).toHaveLength(2);
  });
});

describe("openPullRequest", () => {
  it("runs gh pr create in the repository and returns the URL", async () => {
    const git = fakeToolRunner("git", () => ({}));
    const gh = fakeToolRunner("gh", () => ({
      stdout: "https://github.com/acme/widgets/pull/7\n",
      stderr: "Creating pull request for feature into main",
    }));

    const result = await createGithubCli({ git, gh }).openPullRequest("/repo", {
      title: "Add widgets",
      body: "Details",
      draft: true,
      base: "main",
    });

    expect(result).toEqual({ url: "https://github.com/acme/widgets/pull/7" });
    expect(gh.calls[0]?.args).toEqual([
      "pr",
      "create",
      "--title=Add widgets",
      "--body=Details",
      "--draft",
      "--base=main",
    ]);
    expect(gh.calls[0]?.options.cwd).toBe("/repo");
  });

  it("fails when gh prints no URL", async () => {
    const gh = fakeToolRunner("gh", () => ({ stdout: "done\n" }));
    const cli = createGithubCli({ git: fakeToolRunner("git", () => ({})), gh });
    await expect(
      cli.openPullRequest("/repo", { title: "t", body: "", draft: false }),
    ).rejects.toBeInstanceOf(GitError);
  });

  it("refuses an empty title", async () => {
    const gh = fakeToolRunner("gh", () => ({}));
    const cli = createGithubCli({ git: fakeToolRunner("git", () => ({})), gh });
    await expect(
      cli.openPullRequest("/repo", { title: "  ", body: "", draft: false }),
    ).rejects.toBeInstanceOf(ValidationError);
    expect(gh.calls).toEqual([]);
  });
});

const GITHUB_ORIGIN_REMOTE = { stdout: GITHUB_ORIGIN };

const LIST_JSON = JSON.stringify([
  {
    number: 7,
    title: "Add widgets",
    state: "OPEN",
    isDraft: false,
    url: "https://github.com/acme/widgets/pull/7",
    headRefName: "feature",
    baseRefName: "main",
    author: { login: "octocat" },
    updatedAt: "2026-12-07T10:00:00Z",
  },
]);

const VIEW_JSON = JSON.stringify({
  number: 7,
  title: "Add widgets",
  body: "Adds widgets.",
  state: "OPEN",
  isDraft: true,
  url: "https://github.com/acme/widgets/pull/7",
  headRefName: "feature",
  baseRefName: "main",
  author: { login: "octocat" },
  updatedAt: "2026-12-07T10:00:00Z",
  mergeable: "MERGEABLE",
  additions: 12,
  deletions: 3,
  changedFiles: 1,
  statusCheckRollup: [
    { name: "build", status: "COMPLETED", conclusion: "SUCCESS", detailsUrl: "https://ci/1" },
    { context: "lint", state: "FAILURE", targetUrl: "https://ci/2" },
  ],
  comments: [
    {
      id: 42,
      author: { login: "reviewer" },
      body: "Looks good",
      createdAt: "2026-12-07T11:00:00Z",
      path: "src/app.ts",
      line: 4,
    },
  ],
  commits: [{ oid: "abc1234", messageHeadline: "Add widgets", authors: [{ login: "octocat" }] }],
});

const PR_DIFF = [
  "diff --git a/src/app.ts b/src/app.ts",
  "index 1111111..2222222 100644",
  "--- a/src/app.ts",
  "+++ b/src/app.ts",
  "@@ -1,2 +1,3 @@",
  " const a = 1;",
  "+const b = 2;",
  "diff --git a/src/new.ts b/src/new.ts",
  "new file mode 100644",
  "index 0000000..3333333",
  "--- /dev/null",
  "+++ b/src/new.ts",
  "@@ -0,0 +1 @@",
  "+export const c = 3;",
  "",
].join("\n");

function ghWithPrCommands(overrides: Record<string, string> = {}) {
  return fakeToolRunner("gh", (args) => {
    const command = args.slice(0, 2).join(" ");
    if (command === "auth status") return { code: 0 };
    if (command === "pr list") return { stdout: overrides["pr list"] ?? LIST_JSON };
    if (command === "pr view") return { stdout: overrides["pr view"] ?? VIEW_JSON };
    if (command === "pr diff") return { stdout: overrides["pr diff"] ?? PR_DIFF };
    return {};
  });
}

function signedInCli(gh: ReturnType<typeof ghWithPrCommands>) {
  return createGithubCli({ git: fakeToolRunner("git", () => GITHUB_ORIGIN_REMOTE), gh });
}

describe("listPullRequests", () => {
  it("lists open pull requests through gh and maps them to summaries", async () => {
    const gh = ghWithPrCommands();
    const cli = signedInCli(gh);

    expect(await cli.listPullRequests("/repo", "open")).toEqual({
      available: true,
      reason: null,
      items: [
        {
          number: 7,
          title: "Add widgets",
          state: "open",
          draft: false,
          url: "https://github.com/acme/widgets/pull/7",
          headRefName: "feature",
          baseRefName: "main",
          author: "octocat",
          updatedAt: "2026-12-07T10:00:00Z",
        },
      ],
    });

    const list = gh.calls.find((call) => call.args[1] === "list");
    expect(list?.args).toEqual([
      "pr",
      "list",
      "--state=open",
      "--limit=30",
      "--json=number,title,state,isDraft,url,headRefName,baseRefName,author,updatedAt",
    ]);
    expect(list?.options.cwd).toBe("/repo");
  });

  it("degrades instead of throwing when gh is missing, signed out, or origin is not GitHub", async () => {
    const missingGh = fakeToolRunner("gh", () => ({}), false);
    const missing = await createGithubCli({
      git: fakeToolRunner("git", () => GITHUB_ORIGIN_REMOTE),
      gh: missingGh,
    });
    expect(await missing.listPullRequests("/repo", "open")).toEqual({
      available: false,
      reason: "gh is not installed",
      items: [],
    });
    expect(missingGh.calls).toEqual([]);

    const notGithub = await createGithubCli({
      git: fakeToolRunner("git", () => ({ stdout: "/srv/git/origin.git" })),
      gh: ghWithPrCommands(),
    });
    expect(await notGithub.listPullRequests("/repo", "all")).toEqual({
      available: false,
      reason: "The repository has no GitHub origin",
      items: [],
    });

    const signedOut = await createGithubCli({
      git: fakeToolRunner("git", () => GITHUB_ORIGIN_REMOTE),
      gh: fakeToolRunner("gh", () => ({ code: 1, stderr: "You are not logged in" })),
    });
    expect(await signedOut.listPullRequests("/repo", "open")).toEqual({
      available: false,
      reason: "gh is not signed in",
      items: [],
    });
  });

  it("degrades when gh prints invalid JSON", async () => {
    const cli = await signedInCli(ghWithPrCommands({ "pr list": "not json\n" }));
    expect(await cli.listPullRequests("/repo", "open")).toEqual({
      available: false,
      reason: "gh list printed invalid pull request list JSON",
      items: [],
    });
  });
});

describe("getPullRequest", () => {
  it("reads the pull request, its checks, comments, commits, and parsed diff files", async () => {
    const gh = ghWithPrCommands();
    const cli = signedInCli(gh);

    const detail = await cli.getPullRequest("/repo", 7);

    expect(detail).toMatchObject({
      number: 7,
      title: "Add widgets",
      state: "open",
      draft: true,
      body: "Adds widgets.",
      mergeable: "MERGEABLE",
      additions: 12,
      deletions: 3,
      changedFiles: 1,
      author: "octocat",
      checks: [
        {
          name: "build",
          status: "completed",
          conclusion: "success",
          url: "https://ci/1",
        },
        { name: "lint", status: "completed", conclusion: "failure", url: "https://ci/2" },
      ],
      comments: [
        {
          id: "42",
          author: "reviewer",
          body: "Looks good",
          createdAt: "2026-12-07T11:00:00Z",
          path: "src/app.ts",
          line: 4,
        },
      ],
      commits: [{ sha: "abc1234", message: "Add widgets", author: "octocat" }],
    });
    expect(detail.files).toHaveLength(2);
    expect(detail.files[0]).toMatchObject({
      path: "src/app.ts",
      kind: "modify",
      additions: 1,
      deletions: 0,
      binary: false,
      truncated: false,
    });
    expect(detail.files[1]).toMatchObject({
      path: "src/new.ts",
      kind: "add",
      additions: 1,
    });
  });

  it("fails with a provider error when gh is not installed", async () => {
    const cli = createGithubCli({
      git: fakeToolRunner("git", () => GITHUB_ORIGIN_REMOTE),
      gh: fakeToolRunner("gh", () => ({}), false),
    });
    await expect(cli.getPullRequest("/repo", 7)).rejects.toBeInstanceOf(ProviderError);
  });

  it("rejects JSON that is not a pull request", async () => {
    const cli = await signedInCli(ghWithPrCommands({ "pr view": '{"number":"seven"}' }));
    await expect(cli.getPullRequest("/repo", 7)).rejects.toThrow(
      "gh view printed unexpected pull request JSON",
    );
  });

  it("handles commit authors without a GitHub login and degrades cleanly when pr diff throws GitError", async () => {
    const customView = JSON.stringify({
      ...JSON.parse(VIEW_JSON),
      commits: [
        { oid: "deadbeef", messageHeadline: "External author", authors: [{ name: "Alice" }] },
      ],
    });
    const gh = fakeToolRunner("gh", (args) => {
      const command = args.slice(0, 2).join(" ");
      if (command === "auth status") return { code: 0 };
      if (command === "pr view") return { stdout: customView };
      if (command === "pr diff") return new GitError("output exceeded limit");
      return {};
    });
    const detail = await signedInCli(gh).getPullRequest("/repo", 7);
    expect(detail.commits).toEqual([
      { sha: "deadbeef", message: "External author", author: "Alice" },
    ]);
    expect(detail.files).toEqual([]);
  });
});

describe("commentPullRequest and mergePullRequest", () => {
  it("posts a comment with --body= and merges with --squash", async () => {
    const gh = ghWithPrCommands();
    const cli = signedInCli(gh);

    expect(await cli.commentPullRequest("/repo", 7, "Looks good")).toEqual({ ok: true });
    expect(await cli.mergePullRequest("/repo", 7, "squash")).toEqual({ ok: true });

    expect(gh.calls.map((call) => call.args)).toEqual(
      expect.arrayContaining([
        ["pr", "comment", "7", "--body=Looks good"],
        ["pr", "merge", "7", "--squash"],
      ]),
    );
  });

  it("refuses an empty comment and refuses both commands when gh is missing", async () => {
    const gh = ghWithPrCommands();
    const cli = signedInCli(gh);
    await expect(cli.commentPullRequest("/repo", 7, "   ")).rejects.toBeInstanceOf(ValidationError);

    const missing = createGithubCli({
      git: fakeToolRunner("git", () => GITHUB_ORIGIN_REMOTE),
      gh: fakeToolRunner("gh", () => ({}), false),
    });
    await expect(missing.commentPullRequest("/repo", 7, "hi")).rejects.toBeInstanceOf(
      ProviderError,
    );
    await expect(missing.mergePullRequest("/repo", 7, "merge")).rejects.toBeInstanceOf(
      ProviderError,
    );
  });
});
