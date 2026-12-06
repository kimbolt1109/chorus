import { ValidationError } from "@chorus/core";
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
