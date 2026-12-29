import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

import type { AdapterEvent, OpenSessionOptions } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createClaudeAdapter } from "@/infrastructure/providers/claude/claudeAdapter.js";
import { depsStub } from "@tests/support/adapterDepsStub.js";
import { createTempDir, removeTempDirs } from "@tests/support/gitRepo.js";
import { ScriptedClaude } from "@tests/support/scriptedClaude.js";

const WORKER = { lean: true, keepUserSettings: true };
const GUARD = { hooks: { PreToolUse: [{ matcher: "Bash", hooks: [] }] } };
const OTHER = { hooks: { Stop: [{ hooks: [] }] } };
const RULE = { toolName: "Bash", ruleContent: "git tag:*" };

describe("an approval for always on Claude", () => {
  afterEach(removeTempDirs);

  /** Has the CLI suggest a rule for the project, takes it, and says what was offered and sent. */
  async function takeAlways(
    settings: object,
    options: Partial<OpenSessionOptions>,
    { lean = false }: { lean?: boolean } = {},
  ) {
    const home = createTempDir("chorus-claude-home-");
    mkdirSync(join(home, ".claude"));
    writeFileSync(join(home, ".claude", "settings.json"), JSON.stringify(settings));
    const cli = new ScriptedClaude();
    const adapter = createClaudeAdapter(
      {
        id: "claude-test",
        kind: "claude",
        label: "Claude",
        binaryPath: process.execPath,
        enabled: true,
        lean,
        maxConcurrentSessions: 1,
      },
      depsStub({
        dataDir: createTempDir("chorus-claude-"),
        env: { USERPROFILE: home, HOME: home },
        spawn: () => cli,
      }),
    );
    const cwd = createTempDir("chorus-proj-");
    const session = await adapter.open({ cwd, model: { model: "haiku" }, mode: "ask", ...options });
    const labels: string[] = [];
    const reading = (async () => {
      for await (const event of session.events) labels.push(...lastingLabels(event));
    })();
    await session.startTurn({ text: "tag it", attachments: [] });
    cli.say({
      type: "control_request",
      request_id: "ask-1",
      request: {
        subtype: "can_use_tool",
        tool_name: "Bash",
        input: { command: "git tag x" },
        tool_use_id: "tool-1",
        permission_suggestions: [
          { type: "addRules", behavior: "allow", rules: [RULE], destination: "localSettings" },
        ],
      },
    });
    await vi.waitFor(() => expect(labels).toHaveLength(1));
    await session.respond("ask-1", { type: "option", optionId: "allow_always" });
    await session.close();
    await reading;
    return { label: labels[0], answers: cli.answersTo("ask-1") };
  }

  const granted = (destination: string) => [
    { response: { updatedPermissions: [{ rules: [RULE], destination }] } },
  ];

  it.each([
    ["a lean account", {}, true],
    ["a worker in the project's own folder", WORKER, false],
  ])(
    "counts for the session only in %s without the owner's hook",
    async (_who, options, isLeanAccount) => {
      const { label, answers } = await takeAlways(GUARD, options, { lean: isLeanAccount });

      // No allow rule of a settings file counts there, so one that is saved would ask again.
      expect(label).toBe("Allow Bash(git tag:*) for this session");
      expect(answers).toMatchObject(granted("session"));
    },
  );

  it.each([
    ["an account that runs the owner's hook", GUARD, false],
    ["a lean account whose owner has no such hook", OTHER, true],
  ])("is saved for the project in %s", async (_who, settings, isLeanAccount) => {
    const { label, answers } = await takeAlways(settings, {}, { lean: isLeanAccount });

    expect(label).toBe("Always allow Bash(git tag:*) in this project");
    expect(answers).toMatchObject(granted("localSettings"));
  });
});

function lastingLabels(event: AdapterEvent): string[] {
  if (event.type !== "request.opened" || event.request.kind !== "approval") return [];
  return event.request.options
    .filter(({ kind }) => kind === "allow_always")
    .map(({ label }) => label);
}
