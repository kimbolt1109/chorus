import {
  BackendCliOverviewSchema,
  BackendViewSchema,
  TimerSchema,
  UsageSummarySchema,
  emptyUsageAmounts,
  type BackendCliOverview,
  type BackendView,
  type ProjectFactProposal,
  type Timer,
  type UsageSummary,
  type UsageSummaryRange,
} from "@chorus/core";
import { vi } from "vitest";

import type { RpcRouterDeps } from "@/api/rpcRouter.js";
import type { BackendServicePort } from "@/domain/backends/backendServicePort.js";
import { summarizeCouncil } from "@/domain/council/councilSummary.js";

import { aCouncil } from "./councils.js";
import { aLesson, aPlaybookSnapshot, aReflection } from "./playbook.js";

export function aUsageSummary(range: UsageSummaryRange = "7d"): UsageSummary {
  return UsageSummarySchema.parse({
    range,
    generatedAt: "2026-12-09T10:00:00.000Z",
    totals: { ...emptyUsageAmounts(), sessions: 0, activeDays: 0, viaChorus: emptyUsageAmounts() },
    bySource: [],
    byDay: [],
    byModel: [],
    byProject: [],
    unpricedModels: [],
    scan: { running: false, lastFinishedAt: null },
  });
}

export function aTimer(overrides: Partial<Timer> = {}): Timer {
  return TimerSchema.parse({
    id: "timer-1",
    message: "Continue",
    targets: ["thread:thread-1"],
    trigger: { type: "in", delayMs: 60_000 },
    state: "scheduled",
    fireAt: "2026-12-09T10:01:00.000Z",
    createdAt: "2026-12-09T10:00:00.000Z",
    deliveredAt: null,
    deliveries: [],
    error: null,
    ...overrides,
  });
}

export function aBackendView(): BackendView {
  return BackendViewSchema.parse({
    id: "backend-1",
    cli: "claude",
    name: "Gateway",
    baseUrl: "https://gateway.example.test",
    modelName: "example-model",
    maxContextLength: null,
    authTokenMasked: "sk-••••1234",
    hasAuthToken: true,
    createdAt: "2026-12-09T10:00:00.000Z",
    updatedAt: "2026-12-09T10:00:00.000Z",
  });
}

export function aBackendOverview(): BackendCliOverview {
  return BackendCliOverviewSchema.parse({
    cli: "claude",
    displayName: "Claude Code",
    installed: true,
    version: "1.0.0",
    configPath: "C:/Users/tester/.claude/settings.json",
    auth: { loggedIn: false, accountLabel: null, planLabel: null, method: null },
    everywhere: { mode: "official", backendId: null },
    activeSummary: "Official account",
    externalOverride: null,
    envConflicts: [],
    backends: [aBackendView()],
  });
}

export function aBackendServiceStub(): BackendServicePort {
  return {
    list: vi.fn(async () => ({ clis: [aBackendOverview()] })),
    save: vi.fn(async () => aBackendView()),
    remove: vi.fn(async () => ({})),
    clone: vi.fn(async () => aBackendView()),
    test: vi.fn(async () => ({
      ok: true,
      statusCode: 200,
      latencyMs: 12,
      endpointTested: "https://gateway.example.test/models",
      message: "Reachable",
    })),
    reveal: vi.fn(async () => ({ authToken: "synthetic-token-for-the-router-test" })),
    useEverywhere: vi.fn(async () => aBackendOverview()),
    signIn: vi.fn(async () => ({ launched: true, message: "Opened a terminal." })),
    importSwitchboard: vi.fn(async () => ({ imported: 1, skipped: 0 })),
  };
}

function aFactProposal(): ProjectFactProposal {
  return {
    file: "CLAUDE.md",
    fileExists: true,
    lines: [{ kind: "added", text: "- The dev port is 4173. (2026-12-27)" }],
    firstLine: 3,
    note: null,
    revision: "revision-1",
  };
}

/** Fakes for the router's newer services, such as usage summary, timers, councils and playbook. */
export function aV2RpcStubs(): Pick<
  RpcRouterDeps,
  "usageSummary" | "backends" | "timers" | "councils" | "playbook" | "projectFacts"
> {
  return {
    usageSummary: {
      summary: vi.fn((params) => aUsageSummary(params.range)),
      rescan: vi.fn(async () => ({ running: false, lastFinishedAt: null })),
    },
    backends: aBackendServiceStub(),
    timers: {
      list: vi.fn(() => ({ timers: [aTimer()] })),
      create: vi.fn(async () => aTimer()),
      sendNow: vi.fn(async () => aTimer({ state: "sent" })),
      retry: vi.fn(async () => aTimer()),
      cancel: vi.fn(() => aTimer({ state: "cancelled" })),
      cancelAll: vi.fn(() => ({ cancelled: 2 })),
      targets: vi.fn(async () => ({ targets: [] })),
      focusTarget: vi.fn(async () => ({})),
    },
    councils: {
      start: vi.fn(() => aCouncil()),
      list: vi.fn(() => ({
        councils: [summarizeCouncil(aCouncil())],
        nextCursor: "council-1",
      })),
      get: vi.fn((id: string) => (id === "council-1" ? aCouncil() : null)),
      startFollowUp: vi.fn(() => aCouncil()),
      cancel: vi.fn(async () => aCouncil({ status: "cancelled" })),
    },
    playbook: {
      snapshot: vi.fn(() => aPlaybookSnapshot()),
      save: vi.fn(() => aLesson({ status: "in_use", origin: "user" })),
      decide: vi.fn(() => ({ ok: true as const })),
      reflect: vi.fn(() => aReflection({ status: "running" })),
    },
    projectFacts: {
      list: vi.fn(async () => ({ file: null, facts: [] })),
      propose: vi.fn(async () => aFactProposal()),
      apply: vi.fn(async () => ({ status: "written" as const, file: "CLAUDE.md" })),
    },
  };
}
