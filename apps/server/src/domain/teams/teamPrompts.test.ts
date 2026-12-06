import { TaskResultSchema, type TaskResult } from "@chorus/core";
import { describe, expect, it, vi } from "vitest";

import type { ThreadServicePort } from "@/domain/threads/threadPorts.js";

import { buildAskAgentPrompt, buildFixerPrompt } from "./teamPrompts.js";
import { runStructuredTurn } from "./teamStructuredTurn.js";

describe("teamPrompts and teamStructuredTurn", () => {
  it("dynamically extends the code fence in buildFixerPrompt when tail contains backticks", () => {
    const prompt = buildFixerPrompt({
      goal: "Fix lint",
      tasks: [],
      checkOutput: {
        command: "pnpm test",
        passed: false,
        tail: "error in snippet:\n```ts\nconst x = 1;\n```\nstill broken",
      },
      exitCode: 1,
      attempt: 1,
      maxAttempts: 2,
    });

    expect(prompt).toContain("````text\nerror in snippet:");
    expect(prompt).toContain("\nstill broken\n````");
  });

  it("includes side-turn context in buildAskAgentPrompt when answering for a busy teammate", () => {
    const prompt = buildAskAgentPrompt("Worker A", "Which route?", {
      targetLabel: "Worker B",
      taskSummary: "Implement /api/health",
    });

    expect(prompt).toContain("busy teammate Worker B");
    expect(prompt).toContain("Implement /api/health");
    expect(prompt).toContain("Which route?");
  });

  it("clears an invalid MCP bridge result before running the repair turn", async () => {
    let bridged: TaskResult | null = {
      summary: "invalid semantic result",
      filesChanged: [],
      checks: [],
      openQuestions: [],
    };
    const clearBridgeResult = vi.fn(() => {
      bridged = null;
    });
    let callCount = 0;
    const threads = {
      runTeamTurn: vi.fn(async () => {
        callCount += 1;
        if (callCount === 1) {
          return {
            runId: "r-1",
            status: "completed" as const,
            finalText: "submitted via mcp",
            failure: null,
            tokens: null,
          };
        }
        return {
          runId: "r-2",
          status: "completed" as const,
          finalText: [
            "```chorus-result",
            JSON.stringify({
              summary: "valid repaired result",
              filesChanged: ["a.ts"],
              checks: [],
              openQuestions: [],
            }),
            "```",
          ].join("\n"),
          failure: null,
          tokens: null,
        };
      }),
    } as unknown as ThreadServicePort;

    const result = await runStructuredTurn({
      threads,
      threadId: "t-1",
      prompt: "do work",
      tag: "chorus-result",
      schema: TaskResultSchema,
      acceptBridgeResult: () => bridged,
      clearBridgeResult,
      validate: (value) =>
        value.filesChanged.length > 0
          ? { ok: true }
          : { ok: false, reason: "must list at least one changed file" },
    });

    expect(clearBridgeResult).toHaveBeenCalledTimes(1);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.summary).toBe("valid repaired result");
      expect(result.value.filesChanged).toEqual(["a.ts"]);
    }
  });
});
