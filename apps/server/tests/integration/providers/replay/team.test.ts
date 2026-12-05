import { readFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  JudgeBlockSchema,
  parseTeamBlock,
  TaskResultSchema,
  TeamPlanSchema,
  VerdictBlockSchema,
  type AdapterEvent,
} from "@chorus/core";
import { sessionContractViolations } from "@tests/support/sessionContract.js";

import {
  closeAndDrain,
  latestItems,
  openHarness,
  removeWorkspaces,
  type Harness,
} from "./replayHarness.js";

afterEach(() => {
  removeWorkspaces();
});

/** The final text of the last assistant message a turn produced. */
function finalReply(events: readonly AdapterEvent[]): string {
  const messages = latestItems(events).filter((item) => item.type === "assistant_message");
  const last = messages.at(-1);
  return last?.type === "assistant_message" ? last.text : "";
}

async function runTeamTurn(harness: Harness, text: string): Promise<string> {
  await harness.session.startTurn({ text, attachments: [] });
  await harness.tap.waitForTerminals(1);
  await closeAndDrain(harness);
  return finalReply(harness.tap.events);
}

describe("team scenarios", () => {
  it("answers a chorus-plan prompt with a schema-valid two-task plan", async () => {
    const harness = await openHarness({ mode: "plan" });
    const reply = await runTeamTurn(
      harness,
      "You are the lead engineer.\n\nProject: demo\nGoal:\nAdd retries to the sync command\n\nchorus-plan",
    );

    const parsed = parseTeamBlock(reply, "chorus-plan", TeamPlanSchema);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const [first, second] = parsed.value.tasks;
    expect(parsed.value.tasks).toHaveLength(2);
    expect(second?.dependsOn).toEqual([first?.id]);
    expect(first?.area.some((area) => second?.area.includes(area))).toBe(false);
    expect(parsed.value.summary).toContain("Add retries to the sync command");
    expect(sessionContractViolations(harness.tap.events, { turns: 1 })).toEqual([]);
  });

  it("answers a worker prompt by writing the task file and reporting a schema-valid result", async () => {
    const harness = await openHarness({ mode: "auto" });
    const reply = await runTeamTurn(
      harness,
      "You are a software engineer.\n\nTask outline: Outline the change\nKind: implement.\n\nchorus-result",
    );

    expect(readFileSync(join(harness.cwd, "outline.txt"), "utf8")).toContain("outline");
    const parsed = parseTeamBlock(reply, "chorus-result", TaskResultSchema);
    expect(parsed).toMatchObject({ ok: true, value: { filesChanged: ["outline.txt"] } });
    expect(sessionContractViolations(harness.tap.events, { turns: 1 })).toEqual([]);
  });

  it("answers a reviewer prompt with a passing verdict that parses", async () => {
    const harness = await openHarness({ mode: "auto" });
    const reply = await runTeamTurn(harness, "You are a code reviewer.\n\nchorus-verdict");

    expect(parseTeamBlock(reply, "chorus-verdict", VerdictBlockSchema)).toMatchObject({
      ok: true,
      value: { decision: "pass", score: 90, issues: [] },
    });
  });

  it("answers a judge prompt by choosing the first candidate label it lists", async () => {
    const harness = await openHarness({ mode: "auto" });
    const reply = await runTeamTurn(
      harness,
      'You are the judge.\n\nCandidate claude-a\nCandidate codex-b\n\nValid labels for "winner": claude-a, codex-b.\n\nchorus-judge',
    );

    expect(parseTeamBlock(reply, "chorus-judge", JudgeBlockSchema)).toMatchObject({
      ok: true,
      value: { winner: "claude-a" },
    });
    expect(sessionContractViolations(harness.tap.events, { turns: 1 })).toEqual([]);
  });

  it("falls back to the first heading when the judge prompt has no valid-labels line", async () => {
    const harness = await openHarness({ mode: "auto" });
    const reply = await runTeamTurn(
      harness,
      "Proposal approach-x\nDesign text\n\nProposal approach-y\n\nchorus-judge",
    );

    expect(parseTeamBlock(reply, "chorus-judge", JudgeBlockSchema)).toMatchObject({
      ok: true,
      value: { winner: "approach-x" },
    });
  });
});
