import { describe, expect, it } from "vitest";

import { GitError } from "@/infrastructure/git-core/gitError.js";
import type { ToolRunner } from "@/infrastructure/git-core/gitRunner.js";

import { runStoringObjects } from "./objectRace.js";

/** As git 2.54 for Windows said it, in a worktree whose repository has a space in its path. */
const RACE = [
  "error: unable to write file C:/Side projects/app/.git/objects/06/d85dba38c23d2d05: Permission denied",
  "error: f6.txt: failed to insert into database",
  "error: unable to index file 'f6.txt'",
  "fatal: adding files failed",
].join("\n");

/** Git that fails with these messages, one per call, and then does what it is asked. */
function gitThatSays(...messages: string[]) {
  const calls: string[] = [];
  const git: ToolRunner = {
    tool: "git",
    resolve: () => "git",
    run: async (args) => {
      calls.push(args.join(" "));
      const stderr = messages.shift();
      if (stderr !== undefined) throw new GitError("git add failed", { stderr, exitCode: 128 });
      return { stdout: "done", stderr: "", code: 0 };
    },
  };
  const add = () => runStoringObjects(git, ["add", "-A"], { cwd: "." });
  return { add, calls };
}

describe("runStoringObjects", () => {
  it("runs the command again when another git was storing the same object", async () => {
    const { add, calls } = gitThatSays(RACE, RACE, RACE);
    await expect(add()).resolves.toMatchObject({ stdout: "done" });
    expect(calls).toEqual(["add -A", "add -A", "add -A", "add -A"]);
  });

  it("gives up on objects that git may never write", async () => {
    const { add, calls } = gitThatSays(...Array.from({ length: 20 }, () => RACE));
    await expect(add()).rejects.toThrow("Permission denied");
    expect(calls).toHaveLength(5);
  });

  it.each([
    'error: open("secret.txt"): Permission denied\nfatal: adding files failed',
    "error: unable to write file .git/objects/06/d85dba38c23d2d05: No space left on device",
    "fatal: Unable to create '.git/index.lock': Permission denied",
  ])("does not run it again for another failure: %s", async (message) => {
    const { add, calls } = gitThatSays(message);
    await expect(add()).rejects.toThrow("git add failed");
    expect(calls).toHaveLength(1);
  });
});
