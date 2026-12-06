import { describe, expect, it } from "vitest";

import { createToolRunners } from "./gitTools.js";

const NODE = process.execPath;

describe("createToolRunners", () => {
  it("never lets git or gh wait on a prompt and fixes the locale for both", async () => {
    const { gh } = createToolRunners({
      env: { PATH: process.env.PATH, LC_ALL: "de_DE.UTF-8", GIT_TERMINAL_PROMPT: "1" },
      gitPath: NODE,
      ghPath: NODE,
    });
    const result = await gh.run(
      [
        "-p",
        "JSON.stringify([process.env.GIT_TERMINAL_PROMPT, process.env.GCM_INTERACTIVE, process.env.LC_ALL])",
      ],
      { cwd: process.cwd() },
    );
    expect(JSON.parse(result.stdout)).toEqual(["0", "never", "C"]);
  });

  it("looks both tools up on PATH when no path is given", () => {
    const { git, gh } = createToolRunners({ env: { PATH: "" } });
    expect(git.resolve()).toBeNull();
    expect(gh.resolve()).toBeNull();
    expect([git.tool, gh.tool]).toEqual(["git", "gh"]);
  });
});
