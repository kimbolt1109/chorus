import { TaskResultSchema, TeamPlanSchema, type TaskResult } from "@chorus/core";
import { describe, expect, it } from "vitest";

import type { ThreadServicePort } from "@/domain/threads/threadPorts.js";

import { runStructuredTurn, type StructuredTurnOptions } from "./teamStructuredTurn.js";

const block = (tag: string, value: unknown): string =>
  `\`\`\`${tag}\n${typeof value === "string" ? value : JSON.stringify(value)}\n\`\`\``;

function replying(...replies: string[]) {
  const prompts: string[] = [];
  const threads = {
    runTeamTurn: async (_threadId: string, input: { text: string }) => {
      prompts.push(input.text);
      return {
        runId: `r${prompts.length}`,
        status: "completed",
        finalText: replies[prompts.length - 1] ?? replies.at(-1) ?? "",
        failure: null,
        tokens: null,
      };
    },
  } as unknown as ThreadServicePort;
  return { threads, prompts };
}

describe("a result that was submitted with the tool and then written as a block", () => {
  const EARLY: TaskResult = {
    summary: "written, tests not run yet",
    filesChanged: ["a.ts"],
    checks: [],
    openQuestions: [],
  };
  const FINAL: TaskResult = {
    ...EARLY,
    summary: "one test fails",
    checks: [{ command: "npm test", passed: false }],
    openQuestions: ["Is the old name still needed?"],
  };

  async function endWith(submitted: TaskResult | null, ...replies: string[]) {
    const { threads, prompts } = replying(...replies);
    let stored = submitted;
    const result = await runStructuredTurn({
      threads,
      threadId: "t-1",
      prompt: "do work",
      tag: "chorus-result",
      schema: TaskResultSchema,
      acceptBridgeResult: () => stored,
      clearBridgeResult: () => {
        stored = null;
      },
    });
    return { value: result.ok ? result.value : null, turns: prompts.length };
  }

  it("is the block, which is the agent's last word", async () => {
    const end = await endWith(EARLY, block("chorus-result", FINAL));
    expect(end).toEqual({ value: FINAL, turns: 1 });
  });

  it("is what was submitted when the reply has no block", async () => {
    expect(await endWith(EARLY, "Submitted.")).toEqual({ value: EARLY, turns: 1 });
  });

  it("is asked for once more when the block cannot be read", async () => {
    const end = await endWith(EARLY, block("chorus-result", "{"), block("chorus-result", FINAL));
    expect(end).toEqual({ value: FINAL, turns: 2 });
  });

  it("is what was submitted when the block never becomes readable", async () => {
    const end = await endWith(EARLY, block("chorus-result", "{"));
    expect(end).toEqual({ value: EARLY, turns: 2 });
  });
});

describe("a reply that has to be repaired", () => {
  const TASK = {
    id: "a",
    title: "A",
    brief: "Do a",
    dependsOn: ["ghost"],
    area: [],
    kind: "implement",
    difficulty: "easy",
    topology: "solo",
    acceptance: ["a works"],
  };
  const plan = (task: object, rest: object = { risks: [] }) =>
    block("chorus-plan", { summary: "Plan", tasks: [task], ...rest });
  const GOOD = plan({ ...TASK, dependsOn: [] });

  async function repair(...replies: string[]) {
    const { threads, prompts } = replying(...replies);
    const options: StructuredTurnOptions<unknown> = {
      threads,
      threadId: "t-1",
      prompt: "plan it",
      tag: "chorus-plan",
      schema: TeamPlanSchema,
      validate: (value) =>
        JSON.stringify(value).includes("ghost")
          ? { ok: false, reason: 'task "a" depends on unknown task "ghost"' }
          : { ok: true },
    };
    return { result: await runStructuredTurn(options), prompts };
  }

  it("gets a second repair when the first one brought up another problem", async () => {
    const { result, prompts } = await repair(plan(TASK, {}), plan(TASK), GOOD);
    expect(result.ok).toBe(true);
    expect(prompts[1]).toContain("risks");
    expect(prompts[2]).toContain('unknown task "ghost"');
  });

  it("gets a second repair when fewer problems are left", async () => {
    const { result, prompts } = await repair(
      plan({ ...TASK, title: "", brief: "" }),
      plan({ ...TASK, title: "" }),
      GOOD,
    );
    expect(result.ok).toBe(true);
    expect(prompts).toHaveLength(3);
  });

  it("is given up when a repair changed nothing", async () => {
    const { result, prompts } = await repair(plan(TASK));
    expect(result).toMatchObject({ ok: false, unusableReply: true });
    expect(prompts).toHaveLength(2);
  });

  it("is given up after the second repair in any case", async () => {
    const { result, prompts } = await repair("no block", plan(TASK, {}), plan(TASK), GOOD);
    expect(result).toMatchObject({ ok: false, reason: expect.stringContaining("ghost") });
    expect(prompts).toHaveLength(3);
  });
});
