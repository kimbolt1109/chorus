import { afterEach, describe, expect, it } from "vitest";

import type { PermissionMode } from "@chorus/core";

import { sessionContractViolations } from "@tests/support/sessionContract.js";

import { BUILTIN_SCENARIOS } from "@/infrastructure/providers/replay/builtinScenarios.js";

import { closeAndDrain, itemsOf, openHarness, removeWorkspaces, typesOf } from "./replayHarness.js";

afterEach(() => {
  removeWorkspaces();
});

const MODES: PermissionMode[] = ["plan", "ask", "edits", "auto", "full"];

const SAMPLE_INPUTS: Record<string, string> = {
  echo: "hello there",
  "show-everything": "show me everything",
  "team-plan": "chorus-plan\nProject: demo\nGoal:\nAdd retries",
  "team-result": "chorus-result\nTask outline: Outline the change",
  "team-verdict": "chorus-verdict",
  "team-judge": 'chorus-judge\nCandidate A\nValid labels for "winner": A, B.',
  "usage-limit": "usage limit",
  fail: "fail",
};

describe("built-in replay scenarios", () => {
  it("streams an echo reply in several assistant_message updates ending in a final snapshot", async () => {
    const harness = await openHarness({ adapter: { stepDelayMs: 0 } });
    await harness.session.startTurn({ text: "hello there", attachments: [] });
    await harness.tap.waitForTerminals(1);

    const messages = itemsOf(harness.tap.events).filter(
      (item) => item.type === "assistant_message",
    );
    const finalId = messages.at(-1)?.id;
    const updates = messages.filter((item) => item.id === finalId);
    expect(updates.length).toBeGreaterThanOrEqual(2);
    expect(updates.length).toBeLessThanOrEqual(5);
    const final = updates.at(-1);
    expect(final).toMatchObject({ streaming: false, status: "completed" });
    expect(final?.type === "assistant_message" ? final.text : "").toBe(
      "Replay echo. You wrote:\n\n> hello there",
    );

    await closeAndDrain(harness);
    expect(sessionContractViolations(harness.tap.events, { turns: 1 })).toEqual([]);
  });

  it.each(
    BUILTIN_SCENARIOS.flatMap((scenario) =>
      MODES.map((mode) => ({ scenarioId: scenario.id, mode })),
    ),
  )("keeps the session contract for $scenarioId in $mode mode", async ({ scenarioId, mode }) => {
    const harness = await openHarness({ mode, policy: "allow" });
    await harness.session.startTurn({
      text: SAMPLE_INPUTS[scenarioId] ?? "hello there",
      attachments: [],
    });
    await harness.tap.waitForTerminals(1);
    await closeAndDrain(harness);

    expect(sessionContractViolations(harness.tap.events, { turns: 1 })).toEqual([]);
    expect(harness.responder?.errors ?? []).toEqual([]);
  });

  it("lists every step type and an approval and question under ask mode", async () => {
    const harness = await openHarness({ mode: "ask", policy: "allow" });
    await harness.session.startTurn({ text: "show me everything", attachments: [] });
    await harness.tap.waitForTerminals(1);
    await closeAndDrain(harness);

    expect(typesOf(harness.tap.events)).toEqual(
      new Set([
        "reasoning",
        "assistant_message",
        "tool_call",
        "todo_list",
        "command",
        "file_change",
        "subagent",
        "request",
      ]),
    );
    const opened = harness.tap.events.flatMap((event) =>
      event.type === "request.opened" ? [event.request.kind] : [],
    );
    expect(opened).toEqual(["approval", "approval", "approval", "question"]);
    expect(sessionContractViolations(harness.tap.events, { turns: 1 })).toEqual([]);
  });

  it("reports a fresh session as ready again after each completed turn", async () => {
    const harness = await openHarness({});
    await harness.session.startTurn({ text: "first", attachments: [] });
    await harness.tap.waitForTerminals(1);
    await harness.session.startTurn({ text: "second", attachments: [] });
    await harness.tap.waitForTerminals(2);
    await closeAndDrain(harness);

    const statuses = harness.tap.events.flatMap((event) =>
      event.type === "session.updated" ? [event.status] : [],
    );
    expect(statuses.filter((status) => status === "ready").length).toBeGreaterThanOrEqual(3);
    expect(sessionContractViolations(harness.tap.events, { turns: 2 })).toEqual([]);
  });
});
