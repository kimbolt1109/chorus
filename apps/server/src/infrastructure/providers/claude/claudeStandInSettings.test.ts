import { describe, expect, it } from "vitest";

import { canStopTools, withoutAllowRules } from "./claudeStandInSettings.js";

describe("canStopTools", () => {
  it.each([
    ["with a hook before tools", { hooks: { PreToolUse: [{ hooks: [] }] } }, true],
    ["with such hooks of another shape", { hooks: { PreToolUse: {} } }, true],
    ["with none left before tools", { hooks: { PreToolUse: [], Stop: [{}] } }, false],
    ["with hooks for other moments", { hooks: { Stop: [{}], PostToolUse: [{}] } }, false],
    ["without hooks", { permissions: { allow: ["Bash"] } }, false],
  ])("reads settings %s", (_what, settings, expected) => {
    expect(canStopTools(settings)).toBe(expected);
  });
});

describe("withoutAllowRules", () => {
  it("keeps the other rules and settings, and gives the variables to the process", () => {
    const standIn = withoutAllowRules(
      {
        env: { ANTHROPIC_BASE_URL: "https://backend.test", RETRIES: 3 },
        hooks: { PreToolUse: [{}] },
        enabledPlugins: { "tools@shop": true },
        apiKeyHelper: "key.cmd",
        permissions: { allow: ["Bash(git tag:*)"], deny: ["Bash(rm:*)"], defaultMode: "plan" },
      },
      "/home/me/.claude",
    );

    expect(standIn).toEqual({
      settings: {
        apiKeyHelper: "key.cmd",
        permissions: { deny: ["Bash(rm:*)"], defaultMode: "plan" },
      },
      env: { ANTHROPIC_BASE_URL: "https://backend.test", RETRIES: "3" },
    });
  });

  it.each([
    ["C:\\Users\\Me\\.claude", "//c/Users/Me/.claude"],
    ["/home/me/.claude", "//home/me/.claude"],
  ])("keeps a file rule with one slash on the folder of the settings, %s", (folder, root) => {
    const elsewhere = ["Read(//etc/**)", "Read(~/keys)", "Edit(./x)", "Bash(/bin/rm:*)", "Read"];

    const { settings } = withoutAllowRules(
      { permissions: { deny: ["Read(/keys/**)", ...elsewhere], ask: ["Edit(/notes.md)"] } },
      folder,
    );

    expect(settings["permissions"]).toEqual({
      deny: [`Read(${root}/keys/**)`, ...elsewhere],
      ask: [`Edit(${root}/notes.md)`],
    });
  });
});
