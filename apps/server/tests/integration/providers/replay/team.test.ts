import { readFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  extractFencedBlock,
  JudgeBlockSchema,
  parseTeamBlock,
  TaskResultSchema,
  TeamPlanSchema,
  VerdictBlockSchema,
  type AdapterEvent,
  type TeamBlockTag,
} from "@chorus/core";
import { sessionContractViolations } from "@tests/support/sessionContract.js";

import {
  closeAndDrain,
  latestItems,
  openHarness,
  removeWorkspaces,
  type Harness,
} from "./replayHarness.js";
import {
  conductorPrompt,
  fixPrompt,
  GOAL,
  judgePrompt,
  OUTLINE_TASK,
  reviewerPrompt,
  summaryPrompt,
  VERIFY_TASK,
  workerPrompt,
} from "./teamPrompts.js";

afterEach(() => {
  removeWorkspaces();
});

const BLOCK_TAGS: TeamBlockTag[] = [
  "chorus-plan",
  "chorus-result",
  "chorus-verdict",
  "chorus-judge",
];

/** The last assistant message the session has produced so far. */
function lastReply(events: readonly AdapterEvent[]): string {
  const messages = latestItems(events).filter((item) => item.type === "assistant_message");
  const last = messages.at(-1);
  return last?.type === "assistant_message" ? last.text : "";
}

/** Sends one prompt, waits for its turn to finish completed, and returns that turn's reply. */
async function replyTo(harness: Harness, prompt: string): Promise<string> {
  const finished = harness.tap.terminals().length + 1;
  await harness.session.startTurn({ text: prompt, attachments: [] });
  await harness.tap.waitForTerminals(finished);
  expect(harness.tap.terminals().at(-1)).toMatchObject({ status: "completed" });
  return lastReply(harness.tap.events);
}

describe("team scenarios answer the core team prompts", () => {
  it("answers the conductor prompt with a schema-valid two-task plan", async () => {
    const harness = await openHarness({ mode: "plan" });
    const reply = await replyTo(harness, conductorPrompt());
    await closeAndDrain(harness);

    const parsed = parseTeamBlock(reply, "chorus-plan", TeamPlanSchema);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const [first, second] = parsed.value.tasks;
    expect(parsed.value.tasks.map((task) => task.id)).toEqual(["outline", "verify"]);
    expect(second?.dependsOn).toEqual([first?.id]);
    expect(first?.area.some((area) => second?.area.includes(area))).toBe(false);
    expect(parsed.value.summary).toContain(GOAL);
    expect(sessionContractViolations(harness.tap.events, { turns: 1 })).toEqual([]);
  });

  it("answers a worker prompt by writing the task file and reporting a schema-valid result", async () => {
    const harness = await openHarness({ mode: "auto" });
    const reply = await replyTo(harness, workerPrompt(OUTLINE_TASK));
    await closeAndDrain(harness);

    expect(readFileSync(join(harness.cwd, "outline.txt"), "utf8")).toContain("task outline");
    expect(parseTeamBlock(reply, "chorus-result", TaskResultSchema)).toMatchObject({
      ok: true,
      value: { filesChanged: ["outline.txt"] },
    });
    expect(sessionContractViolations(harness.tap.events, { turns: 1 })).toEqual([]);
  });

  it("writes the second task's own file when its worker prompt names that task", async () => {
    const harness = await openHarness({ mode: "auto" });
    await replyTo(harness, workerPrompt(VERIFY_TASK));
    await closeAndDrain(harness);

    expect(readFileSync(join(harness.cwd, "verify.txt"), "utf8")).toContain("task verify");
  });

  it("rewrites the task file of its earlier worker turn when the fix prompt arrives", async () => {
    const harness = await openHarness({ mode: "auto" });
    await replyTo(harness, workerPrompt(OUTLINE_TASK));
    const reply = await replyTo(harness, fixPrompt());
    await closeAndDrain(harness);

    expect(readFileSync(join(harness.cwd, "outline.txt"), "utf8")).toContain("after review");
    expect(parseTeamBlock(reply, "chorus-result", TaskResultSchema)).toMatchObject({
      ok: true,
      value: { filesChanged: ["outline.txt"] },
    });
    expect(sessionContractViolations(harness.tap.events, { turns: 2 })).toEqual([]);
  });

  it("answers the reviewer prompt with a passing verdict that parses", async () => {
    const harness = await openHarness({ mode: "auto" });
    const reply = await replyTo(harness, reviewerPrompt());
    await closeAndDrain(harness);

    expect(parseTeamBlock(reply, "chorus-verdict", VerdictBlockSchema)).toMatchObject({
      ok: true,
      value: { decision: "pass", score: 90, issues: [] },
    });
  });

  it("answers the judge prompt by choosing the first candidate label it lists", async () => {
    const harness = await openHarness({ mode: "auto" });
    const reply = await replyTo(harness, judgePrompt());
    await closeAndDrain(harness);

    expect(parseTeamBlock(reply, "chorus-judge", JudgeBlockSchema)).toMatchObject({
      ok: true,
      value: { winner: "claude-a" },
    });
  });

  it("answers the summary prompt with markdown and no team block", async () => {
    const harness = await openHarness({ mode: "auto" });
    const reply = await replyTo(harness, summaryPrompt());
    await closeAndDrain(harness);

    for (const heading of ["## What changed", "## What was verified", "## Open risks"]) {
      expect(reply).toContain(heading);
    }
    for (const tag of BLOCK_TAGS) {
      expect(extractFencedBlock(reply, tag)).toBeNull();
    }
  });

  it("answers a plain turn with a team block when the role prompt asks for one", async () => {
    const harness = await openHarness({
      mode: "auto",
      systemPromptAppend: "You review work. Finish with a chorus-verdict block.",
    });
    const reply = await replyTo(harness, "Please check the change.");
    await closeAndDrain(harness);

    expect(parseTeamBlock(reply, "chorus-verdict", VerdictBlockSchema)).toMatchObject({
      ok: true,
      value: { decision: "pass" },
    });
  });

  it("keeps a plain turn as an echo when the role prompt names no team block", async () => {
    const harness = await openHarness({
      mode: "auto",
      systemPromptAppend: "You review work carefully.",
    });
    const reply = await replyTo(harness, "hello");
    await closeAndDrain(harness);

    expect(reply).toContain("Replay echo");
  });
});
