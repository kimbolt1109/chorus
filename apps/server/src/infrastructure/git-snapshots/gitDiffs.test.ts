import { describe, expect, it } from "vitest";

import { fakeToolRunner } from "@tests/support/fakeToolRunner.js";

import { diffTrees } from "./gitDiffs.js";
import { GitError, GitOutputTooLargeError } from "@/infrastructure/git-core/gitError.js";

const SUMMARY = [
  ":100644 100644 1111111 2222222 M",
  "big.txt",
  ":000000 100644 0000000 3333333 A",
  "logo.png",
  "9\t2\tbig.txt",
  "-\t-\tlogo.png",
  "",
].join("\0");

function runnerWithPatch(patch: () => string) {
  return fakeToolRunner("git", (args) => {
    if (args[0] === "rev-parse") {
      const spec = args.at(-1) ?? "";
      if (spec.includes("checkpoints")) return { code: 1 };
      return { stdout: `tree-${spec.replace("^{tree}", "")}\n` };
    }
    if (args.includes("--raw")) return { stdout: SUMMARY };
    return { stdout: patch() };
  });
}

describe("diffTrees", () => {
  it("keeps counts and marks text files truncated when the patch text exceeds the output buffer", async () => {
    const git = runnerWithPatch(() => {
      throw new GitOutputTooLargeError("git diff printed more than the output limit");
    });

    const diff = await diffTrees(git, "/repo", "a", "b");

    expect(diff.files).toEqual([
      {
        path: "big.txt",
        kind: "modify",
        additions: 9,
        deletions: 2,
        patch: "",
        binary: false,
        truncated: true,
      },
      {
        path: "logo.png",
        kind: "add",
        additions: 0,
        deletions: 0,
        patch: "",
        binary: true,
        truncated: false,
      },
    ]);
  });

  it("passes other git failures on", async () => {
    const git = runnerWithPatch(() => {
      throw new GitError("git diff failed");
    });
    await expect(diffTrees(git, "/repo", "a", "b")).rejects.toThrow("git diff failed");
  });

  it("skips git diff entirely when both sides are the same tree", async () => {
    const git = runnerWithPatch(() => "");
    expect(await diffTrees(git, "/repo", "a", "a")).toEqual({ baseRef: "a", files: [] });
    expect(git.calls.some((call) => call.args[0] === "diff")).toBe(false);
  });
});
