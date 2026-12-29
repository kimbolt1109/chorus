import { TaskResultSchema, type PlannedTask, type TaskResult } from "@chorus/core";
import { describe, expect, it, vi } from "vitest";

import type { ThreadServicePort } from "@/domain/threads/threadPorts.js";
import { aTeamTask } from "@tests/support/entities.js";

import {
  buildAskAgentPrompt,
  buildFixerPrompt,
  buildResolverPrompt,
  fallbackSummary,
} from "./teamPrompts.js";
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

  const mergedTask = (id: string, summary: string) =>
    aTeamTask({
      id,
      status: "merged",
      planned: { ...aTeamTask().planned, id, title: `Title of ${id}` },
      result: {
        summary,
        filesChanged: [0, 1, 2, 3].map((at) => `apps/server/src/domain/${id}/part${at}.ts`),
        checks: [],
        openQuestions: [],
      },
    });
  const failing = {
    goal: "Ship it",
    checkOutput: { command: "pnpm test", passed: false, tail: "" },
    exitCode: 1,
    attempt: 2,
    maxAttempts: 2,
  };
  const many = Array.from({ length: 24 }, (_, at) => mergedTask(`task-${at}`, "s".repeat(1_800)));

  it("keeps a fixer's prompt under 8,000 characters in a large run", () => {
    const news = "it passed before this merge";
    const brokenBy = [{ taskId: "task-20", from: "a".repeat(40), commit: "b".repeat(40), news }];
    const previous = { attempt: 1, isKept: true, reply: "word ".repeat(1_000) };
    const prompt = buildFixerPrompt({ ...failing, tasks: many, brokenBy, previous });
    expect(prompt.length).toBeLessThan(8_000);
    expect(count(prompt, "s".repeat(1_800))).toBe(1);
    expect(count(prompt, "Title of ")).toBe(24);
    expect(buildFixerPrompt({ ...failing, tasks: many }).length).toBeLessThan(8_000);
  });

  it("gives a fixer every summary when no merge is known to have broken the check", () => {
    const tasks = [mergedTask("a", "SUMMARY-a"), mergedTask("b", "SUMMARY-b")];
    const prompt = buildFixerPrompt({ ...failing, tasks });
    expect(prompt).toContain("SUMMARY-a");
    expect(prompt).toContain("SUMMARY-b");
  });

  const goal = "Add search.\nNever touch the billing folder.";
  const count = (text: string, part: string): number => text.split(part).length - 1;

  const conflict = {
    goal,
    task: { id: "a", title: "Search", brief: "Add the search route" } as PlannedTask,
    taskBranch: "chorus/task/a",
    integrationBranch: "chorus/team/x",
    conflicts: ["src/app.ts"],
  };

  it("gives the conflict resolver the run's goal, whole and once", () => {
    expect(count(buildResolverPrompt(conflict), goal)).toBe(1);
  });

  it("tells the resolver and the fixer that Uriel commits their work", () => {
    expect(buildResolverPrompt(conflict)).toContain("Uriel commits once conflicts are resolved.");
    const fixer = buildFixerPrompt({ ...failing, tasks: [] });
    expect(fixer).toContain("for Uriel to commit.");
    expect(`${buildResolverPrompt(conflict)}${fixer}`).not.toContain("Chorus");
  });

  it("gives the stand-in for a busy teammate the run's goal, whole and once", () => {
    const prompt = buildAskAgentPrompt("Worker A", "Which route?", {
      targetLabel: "Worker B",
      goal,
    });

    expect(count(prompt, goal)).toBe(1);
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

describe("fallbackSummary", () => {
  const asking = (openQuestions: string[]) =>
    aTeamTask({
      status: "merged",
      result: { summary: "Done", filesChanged: [], checks: [], openQuestions },
    });

  it("does not call a run free of risks while a question is open", () => {
    expect(fallbackSummary("Ship", [asking([])], null)).toMatch(/Open risks\nNone recorded\.$/);
    expect(fallbackSummary("Ship", [asking(["Drop it?"])], null)).toMatch(/still open\.$/);
  });
});
