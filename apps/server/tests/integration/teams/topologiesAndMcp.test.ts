import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { removeTempDirs } from "@tests/support/gitRepo.js";

import {
  CLAUDE_REF,
  cleanupTeamHarnesses,
  CODEX_REF,
  createTeamHarness,
  defaultTeamOptions,
  fencedBlock,
  makeProviderEntry,
} from "./teamHarness.js";

vi.setConfig({ testTimeout: 300_000, hookTimeout: 60_000 });

afterEach(async () => {
  await cleanupTeamHarnesses();
  removeTempDirs();
});

describe("Team engine: best_of_n, debate, and MCP team tools", () => {
  it("runs best_of_n with variant.of < planned.n (ADR 004), judges winner, reviews, and merges", async () => {
    const attemptLabels: string[] = [];
    // Planned n=3, but maxParallel=2 caps staffing to 2 workers (variant.of = 2 < planned.n = 3)!
    const harness = createTeamHarness({
      entries: [
        makeProviderEntry("claude-main", "claude", { maxConcurrentSessions: 1 }),
        makeProviderEntry("codex-main", "codex", { maxConcurrentSessions: 1 }),
        makeProviderEntry("agy-main", "acp", { maxConcurrentSessions: 1 }),
      ],
      script: (turn) => {
        const role = turn.thread.team?.role;
        if (role === "conductor") {
          if (turn.prompt.includes("Write the summary")) return "## Summary\nBest-of-N merged.";
          return fencedBlock("chorus-plan", {
            summary: "Best-of-N algorithm task",
            tasks: [
              {
                id: "algo",
                title: "Design fast parser",
                brief: "Write parser.ts",
                dependsOn: [],
                area: ["parser.ts"],
                kind: "implement",
                difficulty: "hardest",
                topology: "best_of_n",
                n: 3,
                acceptance: ["parser.ts exports parse()"],
              },
            ],
            risks: [],
          });
        }
        if (role === "worker") {
          const wt = turn.thread.worktree!.path;
          const isA = turn.thread.title.includes("Attempt A");
          attemptLabels.push(isA ? "A" : "B");
          expect(turn.prompt).toContain("one of 2 agents attempting");
          writeFileSync(
            join(wt, "parser.ts"),
            isA ? "export const v = 'A';\n" : "export const v = 'B';\n",
          );
          return fencedBlock("chorus-result", {
            summary: isA ? "Attempt A implementation" : "Attempt B cleaner implementation",
            filesChanged: ["parser.ts"],
            checks: [],
            openQuestions: [],
          });
        }
        if (role === "judge") {
          expect(turn.thread.mode).toBe("plan");
          expect(turn.prompt).toContain("Candidate A");
          expect(turn.prompt).toContain("Candidate B");
          expect(turn.prompt).toContain("Diff stat:");
          return fencedBlock("chorus-judge", {
            winner: "B",
            reasons: "Candidate B is cleaner and simpler",
            synthesis: "",
          });
        }
        if (role === "reviewer") {
          return fencedBlock("chorus-verdict", {
            decision: "pass",
            score: 94,
            summary: "Candidate B passes all checks",
            issues: [],
          });
        }
        throw new Error(`Unexpected role: ${role}`);
      },
    });

    const created = await harness.service.create({
      projectId: harness.project.id,
      goal: "Fast parser via best_of_n",
      options: defaultTeamOptions({
        maxParallel: 2,
        reviewersPerTask: 1,
        requirePlanApproval: false,
        requireFinalApproval: true,
        routing: {
          easy: [CLAUDE_REF, CODEX_REF],
          medium: [CLAUDE_REF, CODEX_REF],
          hard: [CLAUDE_REF, CODEX_REF],
          hardest: [CLAUDE_REF, CODEX_REF],
          reviewers: [CODEX_REF, CLAUDE_REF],
          judges: [CLAUDE_REF, CODEX_REF],
        },
      }),
    });

    await harness.waitForRun(created.id, (r) => r.status === "awaiting_final_approval");
    expect(attemptLabels.sort()).toEqual(["A", "B"]);

    await harness.service.finish({ runId: created.id, action: "merge" });
    expect(harness.repo.read("parser.ts")).toBe("export const v = 'B';\n");
    await harness.service.shutdown();
  });

  it("runs debate topology: two read-only proposals -> judge synthesis -> implementer -> review -> merge", async () => {
    const proposalModes: string[] = [];
    let implementerPrompt = "";

    const harness = createTeamHarness({
      script: (turn) => {
        const role = turn.thread.team?.role;
        if (role === "conductor") {
          if (turn.prompt.includes("Write the summary")) return "## Summary\nDebate shipped.";
          return fencedBlock("chorus-plan", {
            summary: "Debate caching strategy",
            tasks: [
              {
                id: "cache",
                title: "Design cache layer",
                brief: "Build cache.ts",
                dependsOn: [],
                area: ["cache.ts"],
                kind: "implement",
                difficulty: "hard",
                topology: "debate",
                acceptance: ["cache.ts implements bounded LRU cache"],
              },
            ],
            risks: [],
          });
        }
        if (role === "worker" && turn.thread.title.startsWith("Proposal")) {
          proposalModes.push(turn.thread.mode);
          expect(turn.thread.worktree).toBeNull();
          return fencedBlock("chorus-result", {
            summary: `Proposal from ${turn.thread.profileId}`,
            filesChanged: ["cache.ts"],
            checks: [],
            openQuestions: [],
          });
        }
        if (role === "judge") {
          expect(turn.prompt).toContain("Proposal A");
          expect(turn.prompt).toContain("Proposal B");
          return fencedBlock("chorus-judge", {
            winner: "A",
            reasons: "Proposal A bounds memory cleanly",
            synthesis: "Use a Map-based LRU cache capped at 256 entries with TTL eviction.",
          });
        }
        if (role === "worker" && turn.thread.title.startsWith("Implementer")) {
          implementerPrompt = turn.prompt;
          expect(turn.thread.worktree).not.toBeNull();
          writeFileSync(join(turn.thread.worktree!.path, "cache.ts"), "export const MAX = 256;\n");
          return fencedBlock("chorus-result", {
            summary: "Implemented Map-based LRU cache",
            filesChanged: ["cache.ts"],
            checks: [],
            openQuestions: [],
          });
        }
        if (role === "reviewer") {
          return fencedBlock("chorus-verdict", {
            decision: "pass",
            score: 92,
            summary: "Matches synthesized design",
            issues: [],
          });
        }
        throw new Error(`Unexpected turn: ${role}/${turn.thread.title}`);
      },
    });

    const created = await harness.service.create({
      projectId: harness.project.id,
      goal: "Caching via debate",
      options: defaultTeamOptions({
        reviewersPerTask: 1,
        requirePlanApproval: false,
        requireFinalApproval: true,
      }),
    });

    await harness.waitForRun(created.id, (r) => r.status === "awaiting_final_approval");
    expect(proposalModes).toEqual(["plan", "plan"]);
    expect(implementerPrompt).toContain("Map-based LRU cache capped at 256 entries");

    await harness.service.finish({ runId: created.id, action: "merge" });
    expect(harness.repo.read("cache.ts")).toBe("export const MAX = 256;\n");
    await harness.service.shutdown();
  });

  it("supports team_post, team_inbox, report_status, ask_agent side turns, and submit_result via TeamBridge", async () => {
    let conductorThreadId = "";
    let askAnswerReceived = "";
    let history = "";

    const harness = createTeamHarness({
      script: async (turn) => {
        const role = turn.thread.team?.role;
        const token = turn.mcpToken;

        if (role === "conductor") {
          conductorThreadId = turn.thread.id;
          if (turn.prompt.includes("Direct question from teammate")) {
            return "Use port 4317 for the health endpoint.";
          }
          if (turn.prompt.includes("Write the summary")) return "## Summary\nMCP tools worked.";
          return fencedBlock("chorus-plan", {
            summary: "Single MCP-enabled worker task",
            tasks: [
              {
                id: "mcp-task",
                title: "Use MCP team tools",
                brief: "Coordinate with conductor and submit via MCP",
                dependsOn: [],
                area: ["mcp.txt"],
                kind: "implement",
                difficulty: "easy",
                topology: "solo",
                acceptance: ["mcp.txt has the port from conductor"],
              },
            ],
            risks: [],
          });
        }

        if (role === "worker") {
          expect(token).toBeTruthy();
          await harness.bridge.handleToolCall(token!, "report_status", {
            message: "Checking port with conductor",
          });
          await harness.bridge.handleToolCall(token!, "team_post", {
            to: "all",
            text: "Starting mcp-task",
          });
          const asked = await harness.bridge.handleToolCall(token!, "ask_agent", {
            targetThreadId: conductorThreadId,
            question: "Which port should I write?",
          });
          expect(asked.isError).toBeUndefined();
          askAnswerReceived = asked.content[0]?.text ?? "";

          const inbox = await harness.bridge.handleToolCall(token!, "team_inbox", { all: true });
          history = inbox.content[0]?.text ?? "";

          writeFileSync(join(turn.thread.worktree!.path, "mcp.txt"), `${askAnswerReceived}\n`);
          const submitted = await harness.bridge.handleToolCall(token!, "submit_result", {
            summary: "Wrote mcp.txt using submit_result tool",
            filesChanged: ["mcp.txt"],
            checks: [],
            openQuestions: [],
          });
          expect(submitted.isError).toBeUndefined();
          // Intentionally return plain prose with NO chorus-result fenced block!
          return "Submitted via MCP tool.";
        }

        return fencedBlock("chorus-verdict", {
          decision: "pass",
          score: 96,
          summary: "Verified",
          issues: [],
        });
      },
    });

    const created = await harness.service.create({
      projectId: harness.project.id,
      goal: "Verify live MCP tools",
      options: defaultTeamOptions({
        reviewersPerTask: 1,
        requirePlanApproval: false,
        requireFinalApproval: true,
      }),
    });

    await harness.waitForRun(created.id, (r) => r.status === "awaiting_final_approval");
    expect(askAnswerReceived).toBe("Use port 4317 for the health endpoint.");
    for (const said of [
      "you to all: Checking port with conductor",
      "you to all: Starting mcp-task",
      "you to another agent: Which port should I write?",
      "to you: Use port 4317",
    ]) {
      expect(history).toContain(said);
    }

    await harness.service.finish({ runId: created.id, action: "merge" });
    expect(harness.repo.read("mcp.txt")).toContain("4317");

    // Tokens for completed run must be revoked!
    const workerTurn = harness.turns.find((t) => t.thread.team?.role === "worker");
    expect(workerTurn?.mcpToken).toBeTruthy();
    expect(harness.bridge.isValidToken(workerTurn!.mcpToken!)).toBe(false);
    await harness.service.shutdown();
  });
});
