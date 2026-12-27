import {
  renderDotSpriteInline,
  type Council,
  type OrchestrationTopologySnapshot,
  type ProviderEntry,
  type TeamRun,
  type TeamSnapshot,
  type UsageHistory,
  type UsageSummary,
} from "@chorus/core";
import { describe, expect, it } from "vitest";

import { stripAnsi } from "./ansi.js";
import {
  renderConnectorsView,
  renderCouncilView,
  renderTeamView,
  renderUsageView,
} from "./orchestrationViews.js";
import { deriveTeamLayers } from "./projections.js";
import { createInitialTuiState, type TuiState } from "./viewState.js";

function sampleState(): TuiState {
  const providers: ProviderEntry[] = [
    {
      profile: {
        id: "claude",
        kind: "claude",
        label: "Claude Code",
        binaryPath: null,
        enabled: true,
        lean: false,
        maxConcurrentSessions: 2,
      },
      capabilities: {
        permissionModes: ["ask", "plan", "auto"],
        supportsInterrupt: true,
        supportsResume: true,
        supportsFork: true,
        supportsSteer: true,
        supportsModelSwitch: true,
        supportsModeSwitch: true,
        supportsApprovals: true,
        supportsQuestions: true,
        supportsSystemPromptAppend: true,
        supportsMcpInjection: true,
        supportsImages: true,
        streamsCommandOutput: true,
        hasBackgroundWork: true,
        reportsQuota: true,
      },
      status: {
        profileId: "claude",
        installed: true,
        version: "2.1.0",
        signedIn: "yes",
        binaryPath: "/usr/local/bin/claude",
        models: [],
        warnings: [],
        checkedAt: "2026-12-09T00:00:00.000Z",
      },
      quota: {
        profileId: "claude",
        readAt: "2026-12-09T00:00:00.000Z",
        source: "cli-call",
        windows: [{ id: "5h", label: "5h window", usedPercent: 42, resetsAt: null, pool: null }],
      },
    },
  ];
  const teamRun: TeamRun = {
    id: "team-1",
    projectId: "proj-1",
    goal: "Ship Uriel TUI",
    status: "running",
    options: {
      conductor: { profileId: "claude", model: "opus" },
      routing: {
        easy: [{ profileId: "claude", model: "haiku" }],
        medium: [{ profileId: "claude", model: "sonnet" }],
        hard: [{ profileId: "codex", model: "gpt-6.2-sol" }],
        hardest: [{ profileId: "claude", model: "opus" }],
        reviewers: [{ profileId: "codex", model: "gpt-6.2-sol" }],
        judges: [{ profileId: "claude", model: "opus" }],
      },
      maxParallel: 3,
      reviewersPerTask: 1,
      maxReviewRounds: 3,
      passScore: 80,
      requirePlanApproval: true,
      requireFinalApproval: true,
      checkCommand: "pnpm test",
      usageCutoffPercent: 85,
    },
    plan: null,
    feedback: [],
    conductorThreadId: null,
    baseRef: "HEAD",
    baseBranch: "main",
    integrationBranch: "team/uriel-tui",
    summary: null,
    failure: null,
    createdAt: "2026-12-09T00:00:00.000Z",
    updatedAt: "2026-12-09T00:00:00.000Z",
  };

  return {
    ...createInitialTuiState({ serverUrl: "http://127.0.0.1:4317", noColor: true }),
    connection: "open",
    shell: { projects: [], threads: [], teamRuns: [teamRun], providers },
  };
}

describe("orchestrationViews", () => {
  it("renders Sakana Fugu Council stages, agreement, dissent, and voice dot sprites", () => {
    const base = sampleState();
    const council: Council = {
      id: "c-1",
      projectId: null,
      groupId: null,
      question: "WAL vs journal mode?",
      context: null,
      format: "fugu",
      status: "decided",
      round: 1,
      maxVerificationRounds: 2,
      seats: [
        {
          seatId: "s-a",
          label: "A",
          role: "voice",
          model: { profileId: "claude", model: "opus" },
          lens: "Reliability",
          threadId: null,
          status: "done",
          absentReason: null,
        },
        {
          seatId: "s-b",
          label: "B",
          role: "voice",
          model: { profileId: "codex", model: "gpt-6.2-sol" },
          lens: "Latency",
          threadId: null,
          status: "done",
          absentReason: null,
        },
        {
          seatId: "s-c",
          label: "C",
          role: "voice",
          model: { profileId: "opencode", model: "qwen3" },
          lens: "Ops",
          threadId: null,
          status: "done",
          absentReason: null,
        },
      ],
      plan: {
        summary: "Compare concurrency and checkpoint recovery",
        subproblems: ["Locking", "Crash recovery"],
        acceptanceChecks: ["No SQLITE_BUSY"],
        suggestedLenses: ["Reliability"],
      },
      answers: [
        {
          seatId: "s-a",
          label: "A",
          round: 1,
          rawText: "...",
          block: {
            position: "Enable WAL mode",
            confidence: "high",
            keyPoints: ["Concurrent reads"],
          },
          at: "2026-12-09T00:00:00.000Z",
        },
      ],
      critiques: [
        {
          seatId: "s-b",
          label: "B",
          round: 1,
          rawText: "...",
          block: { ranking: ["A", "C"], notes: [], changedPosition: false, revisedPosition: null },
          at: "2026-12-09T00:00:00.000Z",
        },
      ],
      verifications: [
        {
          seatId: "s-v",
          round: 1,
          rawText: "...",
          block: { passed: true, winningLabel: "A", score: 94, checks: [], requiredFixes: [] },
          at: "2026-12-09T00:00:00.000Z",
        },
      ],
      decision: {
        seatId: "s-chair",
        round: 1,
        rawText: "...",
        block: {
          recommendation: "Enable WAL with busy_timeout=5000",
          reasons: ["Concurrent reads"],
          agreement: "majority",
          dissent: [{ label: "C", point: "Check network-mounted filesystems" }],
          confidence: "high",
          openQuestions: [],
          nextSteps: [],
        },
        fallbackChair: false,
        at: "2026-12-09T00:00:00.000Z",
      },
      error: null,
      createdAt: "2026-12-09T00:00:00.000Z",
      updatedAt: "2026-12-09T00:00:00.000Z",
    };

    const out = stripAnsi(renderCouncilView({ ...base, council }, { width: 104, noColor: true }));
    expect(out).toContain(
      "[✓] Decompose -> [✓] Voices A/B/C -> [✓] Blind Cross-Check -> [✓] Verifier -> [✓] Chair Decision",
    );
    const narrow = stripAnsi(renderCouncilView({ ...base, council }, { width: 80, noColor: true }));
    expect(narrow).toContain("[✓] Chair Decision");
    expect(out).toContain("Agreement: majority");
    expect(out).toContain("Dissent:");
    expect(out).toContain("Check network-mounted filesystems");
    expect(out).toContain(renderDotSpriteInline("claude", "done"));
    expect(out).toContain(renderDotSpriteInline("codex", "done"));
    expect(out).toContain(renderDotSpriteInline("opencode", "done"));
  });

  it("gives the verifier's verdict on the round the chair decided on", () => {
    const at = "2026-12-09T00:00:00.000Z";
    const verdict = (round: number, score: number) => ({
      seatId: "s-v",
      round,
      rawText: "...",
      block: { passed: false, winningLabel: "A", score, checks: [], requiredFixes: [] },
      at,
    });
    const decision = {
      seatId: "s-chair",
      round: 1,
      rawText: "...",
      block: {
        recommendation: "Enable WAL",
        reasons: [],
        agreement: "majority" as const,
        dissent: [],
        confidence: "medium" as const,
        openQuestions: [],
        nextSteps: [],
      },
      fallbackChair: false,
      at,
    };
    const council: Council = {
      id: "c-2",
      projectId: null,
      groupId: null,
      question: "WAL?",
      context: null,
      format: "fugu",
      status: "decided",
      round: 2,
      maxVerificationRounds: 2,
      seats: [],
      plan: null,
      answers: [],
      critiques: [],
      verifications: [verdict(1, 90), verdict(2, 40)],
      decision,
      error: null,
      createdAt: at,
      updatedAt: at,
    };
    const verifierLine = (shown: Council) =>
      stripAnsi(renderCouncilView({ ...sampleState(), council: shown }, { noColor: true }))
        .split("\n")
        .find((line) => line.includes("Verifier:"));

    expect(verifierLine(council)).toContain("FAIL (90/100)");
    expect(verifierLine({ ...council, status: "answering" })).toContain("FAIL (40/100)");
    const unchecked = {
      ...council,
      decision: { ...decision, round: 2 },
      verifications: [verdict(1, 90)],
    };
    expect(verifierLine(unchecked)).toBeUndefined();
  });

  it("shows each seat's position and the ranking as of the round the chair decided on", () => {
    const at = "2026-12-09T00:00:00.000Z";
    const seat = (label: string) => ({
      seatId: `s-${label}`,
      label,
      role: "voice" as const,
      model: { profileId: "claude", model: "m" },
      lens: null,
      threadId: null,
      status: "done" as const,
      absentReason: null,
    });
    const answer = (label: string, round: number) => ({
      seatId: `s-${label}`,
      label,
      round,
      rawText: "...",
      block: { position: `${label} in round ${round}`, confidence: "high" as const, keyPoints: [] },
      at,
    });
    const critique = (label: string, round: number, ranking: string[]) => ({
      seatId: `s-${label}`,
      label,
      round,
      rawText: "...",
      block: { ranking, notes: [], changedPosition: false, revisedPosition: null },
      at,
    });
    const council: Council = {
      id: "c-3",
      projectId: null,
      groupId: null,
      question: "WAL?",
      context: null,
      format: "fugu",
      status: "decided",
      round: 2,
      maxVerificationRounds: 2,
      seats: [seat("A"), seat("B"), seat("C")],
      plan: null,
      answers: ["A", "B", "C"].flatMap((label) => [answer(label, 1), answer(label, 2)]),
      critiques: [
        critique("A", 1, ["C", "B"]),
        critique("B", 1, ["C", "A"]),
        critique("C", 1, ["B", "A"]),
        critique("A", 2, ["B", "C"]),
        critique("B", 2, ["A", "C"]),
        critique("C", 2, ["A", "B"]),
      ],
      verifications: [],
      decision: {
        seatId: "s-chair",
        round: 1,
        rawText: "...",
        block: {
          recommendation: "Enable WAL",
          reasons: [],
          agreement: "majority",
          dissent: [],
          confidence: "medium",
          openQuestions: [],
          nextSteps: [],
        },
        fallbackChair: false,
        at,
      },
      error: null,
      createdAt: at,
      updatedAt: at,
    };
    const shownAs = (shown: Council) =>
      stripAnsi(
        renderCouncilView({ ...sampleState(), council: shown }, { width: 120, noColor: true }),
      );

    expect(shownAs(council)).toContain("A in round 1");
    expect(shownAs(council)).not.toContain("in round 2");
    expect(shownAs(council)).toContain("Cross-Check Ranking: C > B > A");
    const running = { ...council, status: "answering" as const };
    expect(shownAs(running)).toContain("A in round 2");
    expect(shownAs(running)).toContain("Cross-Check Ranking: A > B > C");

    const tied = [critique("A", 1, ["C", "B"]), critique("B", 1, ["C", "A"])];
    expect(shownAs({ ...council, critiques: tied })).toContain("Cross-Check Ranking: C > A = B");
    expect(shownAs({ ...council, critiques: [] })).not.toContain("Cross-Check Ranking");
  });

  it("says GrokBot is off instead of listing layers when the server reports it off", () => {
    const base = sampleState();
    const off: OrchestrationTopologySnapshot = {
      enabled: false,
      layers: [],
      activeHandoffs: [],
      connectedConnectors: [],
      recentHandoffs: [],
    };

    expect(deriveTeamLayers({ ...base, topology: off })).toEqual([]);
    const out = stripAnsi(renderTeamView({ ...base, topology: off }, { width: 96, noColor: true }));
    expect(out).toContain("GrokBot is off");
    expect(out).not.toContain("Specialist");
    expect(out).not.toContain("active)");
  });

  it("lists the server's layers when GrokBot is on", () => {
    const base = sampleState();
    const on: OrchestrationTopologySnapshot = {
      enabled: true,
      layers: [
        {
          layer: "chief",
          label: "Chief of Staff",
          healthy: true,
          activeCount: 2,
          detail: "1 team run, 0 workflows, 1 handoff",
        },
      ],
      activeHandoffs: [],
      connectedConnectors: [],
      recentHandoffs: [],
    };

    const out = stripAnsi(renderTeamView({ ...base, topology: on }, { width: 96, noColor: true }));
    expect(out).toContain("Chief of Staff (2 active)");
    expect(out).not.toContain("GrokBot is off");
  });

  it("renders Team 4-layer GrokBot view, Connectors view, and Usage view", () => {
    const base = sampleState();
    const teamRun = base.shell.teamRuns[0]!;
    const teamSnap: TeamSnapshot = {
      run: teamRun,
      tasks: [
        {
          runId: "team-1",
          id: "build-views",
          planned: {
            id: "build-views",
            title: "Implement deterministic views",
            brief: "Render all tabs",
            dependsOn: [],
            area: ["apps/tui"],
            kind: "implement",
            difficulty: "medium",
            topology: "solo",
            acceptance: ["views render cleanly"],
          },
          status: "running",
          assignee: { profileId: "codex", model: "gpt-6.2-sol" },
          workerThreadIds: [],
          activeThreadId: null,
          branch: "team/build-views",
          attempts: 1,
          reviewRound: 0,
          result: null,
          verdicts: [],
          escalation: null,
          updatedAt: "2026-12-09T00:00:00.000Z",
        },
      ],
      messages: [],
    };
    const teamOut = stripAnsi(
      renderTeamView({ ...base, teamsById: { "team-1": teamSnap } }, { width: 96, noColor: true }),
    );
    expect(teamOut).toContain("Chief");
    expect(teamOut).toContain("Specialist");
    expect(teamOut).toContain("Runtime");
    expect(teamOut).toContain("Connector");
    expect(teamOut).toContain("Implement deterministic views");
    const opensAt = "2026-12-09T04:30:00.000Z";
    const waiting = { profileId: "codex", until: opensAt, opensAt, canStartAnyway: false };
    const parked = {
      ...teamSnap,
      tasks: teamSnap.tasks.map((task) => ({ ...task, parked: waiting })),
    };
    expect(
      stripAnsi(renderTeamView({ ...base, teamsById: { "team-1": parked } }, { width: 120 })),
    ).toContain("Waits for codex, opens 9 Dec, ");

    const connOut = stripAnsi(renderConnectorsView(base, { width: 96, noColor: true }));
    expect(connOut).toContain("Claude Code");
    expect(connOut).toContain("Codex");
    expect(connOut).toContain("Antigravity");
    expect(connOut).toContain("OpenCode");
    expect(connOut).toContain("Qwen Code");
    expect(connOut).toContain("Hermes");
    expect(connOut).toContain("Custom TUI");
    expect(connOut).toContain("[Enter] Attach TUI");

    const usageSummary: UsageSummary = {
      range: "7d",
      generatedAt: "2026-12-09T00:00:00.000Z",
      totals: {
        inputTokens: 100_000,
        outputTokens: 25_000,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        reasoningTokens: 0,
        totalTokens: 125_000,
        valueUsd: 4.5,
        sessions: 8,
        activeDays: 3,
        viaChorus: {
          inputTokens: 50_000,
          outputTokens: 10_000,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          reasoningTokens: 0,
          totalTokens: 60_000,
          valueUsd: 2.1,
        },
      },
      bySource: [
        {
          source: "claude_code",
          amounts: {
            inputTokens: 100_000,
            outputTokens: 25_000,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            reasoningTokens: 0,
            totalTokens: 125_000,
            valueUsd: 4.5,
          },
          viaChorus: {
            inputTokens: 50_000,
            outputTokens: 10_000,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            reasoningTokens: 0,
            totalTokens: 60_000,
            valueUsd: 2.1,
          },
          sessions: 8,
          coverage: {
            since: "2026-12-01",
            lastReadAt: "2026-12-09T00:00:00.000Z",
            detail: "per_message",
            viaChorusExactSince: null,
            note: null,
          },
        },
      ],
      byDay: [],
      byModel: [],
      byProject: [],
      unpricedModels: [],
      scan: { running: false, lastFinishedAt: null },
    };
    const usageHistory: UsageHistory = {
      range: "7d",
      totalTurns: 5,
      totalInputTokens: 1000,
      totalOutputTokens: 500,
      totalCachedInputTokens: 200,
      cacheHitRate: 0.2,
      estimatedCostUsd: 1.25,
      byModel: [],
      byDay: [],
    };
    const usageOut = stripAnsi(
      renderUsageView({ ...base, usageSummary, usageHistory }, { width: 96, noColor: true }),
    );
    expect(usageOut).toContain("125k");
    expect(usageOut).toContain("$4.50");
    expect(usageOut).toContain("Through Uriel: ");
    expect(usageOut).toContain("5h window");
    expect(usageOut).toContain("42%");
  });
});
