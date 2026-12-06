import { describe, expect, it } from "vitest";

import { createToolRunners } from "./gitTools.js";

describe("createToolRunners", () => {
  it("looks both tools up on PATH when no path is given", () => {
    const { git, gh } = createToolRunners({ env: { PATH: "" } });
    expect(git.resolve()).toBeNull();
    expect(gh.resolve()).toBeNull();
    expect([git.tool, gh.tool]).toEqual(["git", "gh"]);
  });
});
