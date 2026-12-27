import { TaskResultSchema, type TaskResult } from "@chorus/core";
import { describe, expect, it } from "vitest";

import type { ThreadServicePort } from "@/domain/threads/threadPorts.js";

import { runStructuredTurn } from "./teamStructuredTurn.js";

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
