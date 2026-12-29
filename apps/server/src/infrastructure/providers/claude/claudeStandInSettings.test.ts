import { describe, expect, it } from "vitest";

import { policyWithoutAllowRules, standInFor } from "./claudeStandInSettings.js";

describe("standInFor", () => {
  const withAllowRules = false;

  it("keeps the other rules and settings, and gives the variables to the process", () => {
    const standIn = standInFor(
      {
        env: { ANTHROPIC_BASE_URL: "https://backend.test", RETRIES: 3 },
        hooks: { PreToolUse: [{}] },
        enabledPlugins: { "tools@shop": true },
        apiKeyHelper: "key.cmd",
        permissions: { allow: ["Bash(git tag:*)"], deny: ["Bash(rm:*)"], defaultMode: "plan" },
      },
      "/home/me/.claude",
      { withAllowRules },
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

    const { settings } = standInFor(
      { permissions: { deny: ["Read(/keys/**)", ...elsewhere], ask: ["Edit(/notes.md)"] } },
      folder,
      { withAllowRules },
    );

    expect(settings["permissions"]).toEqual({
      deny: [`Read(${root}/keys/**)`, ...elsewhere],
      ask: [`Edit(${root}/notes.md)`],
    });
  });

  it("keeps the allow rules too when asked, with their files in the same folder", () => {
    const permissions = { allow: ["Bash(git tag:*)", "Edit(/notes.md)"] };

    const standIn = standInFor({ permissions }, "/home/me/.claude", { withAllowRules: true });

    expect(standIn.settings).toEqual({
      permissions: { allow: ["Bash(git tag:*)", "Edit(//home/me/.claude/notes.md)"] },
    });
  });
});

describe("policyWithoutAllowRules", () => {
  it("repeats the ask and deny rules of every file, each for its own folder", () => {
    const policy = policyWithoutAllowRules([
      {
        folder: "/home/me/.claude",
        settings: { permissions: { allow: ["Bash"], deny: ["Read(/keys)"], ask: ["WebFetch"] } },
      },
      { folder: "/repo", settings: { permissions: { allow: ["Edit"], deny: ["Read(/keys)"] } } },
      { folder: "/repo", settings: { permissions: { deny: "Bash" } } },
      { folder: "/repo", settings: {} },
    ]);

    expect(policy).toEqual({
      allowManagedPermissionRulesOnly: true,
      permissions: {
        ask: ["WebFetch"],
        deny: ["Read(//home/me/.claude/keys)", "Read(//repo/keys)"],
      },
    });
  });
});
