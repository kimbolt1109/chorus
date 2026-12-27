import type { ProviderCapabilities } from "../provider/capabilities.js";
import type { ModelRef } from "../provider/models.js";
import type { ProviderProfile, QuotaWindow, UsageSnapshot } from "../provider/profiles.js";
import type { RoutingContext } from "./routing.js";
import type { SchedulerInput } from "./scheduling/teamActions.js";
import type { RoutingTable, TeamOptions, TeamRun, TeamTask, TeamTaskStatus } from "./teamModel.js";
import type { PlannedTask, ReviewVerdict } from "./teamPlan.js";

export const CLAUDE = "claude-a";
export const CODEX = "codex-a";
export const AGY = "agy-a";

export function modelRef(profileId: string, model: string): ModelRef {
  return { profileId, model };
}

export const OPUS = modelRef(CLAUDE, "opus");
export const SOL = modelRef(CODEX, "sol");
export const GEMINI = modelRef(AGY, "gemini");

export const CAPABILITIES: ProviderCapabilities = {
  permissionModes: ["plan", "ask", "edits", "auto", "full"],
  supportsInterrupt: true,
  supportsResume: true,
  supportsFork: false,
  supportsSteer: false,
  supportsModelSwitch: false,
  supportsModeSwitch: false,
  supportsApprovals: true,
  supportsQuestions: false,
  supportsSystemPromptAppend: true,
  supportsMcpInjection: true,
  supportsImages: false,
  streamsCommandOutput: false,
  hasBackgroundWork: false,
  reportsQuota: true,
};

export function profile(
  id: string,
  kind: ProviderProfile["kind"],
  overrides: Partial<ProviderProfile> = {},
): ProviderProfile {
  return {
    id,
    kind,
    label: id,
    binaryPath: null,
    enabled: true,
    lean: false,
    maxConcurrentSessions: 2,
    ...overrides,
  };
}

export function usage(profileId: string, ...usedPercents: number[]): UsageSnapshot {
  return {
    profileId,
    windows: usedPercents.map((usedPercent, index) => ({
      id: `window-${index}`,
      label: `window ${index}`,
      usedPercent,
      resetsAt: null,
      pool: null,
    })),
    readAt: "2026-12-06T00:00:00.000Z",
    source: "cli-call",
  };
}

/** When the fixtures take place. */
export const NOW = Date.parse("2026-12-06T00:00:00.000Z");

const HOUR = 3_600_000;

/** One reading of an account: how full each window is, and in how many hours it starts again. */
export function usageUntil(
  profileId: string,
  ...windows: Array<{ used: number; hours: number | null } & Partial<QuotaWindow>>
): UsageSnapshot {
  return {
    ...usage(profileId),
    windows: windows.map(({ used, hours, ...window }, index) => ({
      id: `window-${index}`,
      label: `window ${index}`,
      usedPercent: used,
      resetsAt: hours === null ? null : new Date(NOW + hours * HOUR).toISOString(),
      pool: null,
      ...window,
    })),
  };
}

/** Three enabled accounts of three provider kinds, two sessions each, no quota readings. */
export function routingContext(overrides: Partial<RoutingContext> = {}): RoutingContext {
  return {
    profiles: [
      { profile: profile(CLAUDE, "claude"), capabilities: CAPABILITIES },
      { profile: profile(CODEX, "codex"), capabilities: CAPABILITIES },
      { profile: profile(AGY, "acp"), capabilities: CAPABILITIES },
    ],
    quota: {},
    activeSessions: {},
    cutoffPercent: 90,
    now: NOW,
    ...overrides,
  };
}

export function routingTable(overrides: Partial<RoutingTable> = {}): RoutingTable {
  return {
    easy: [GEMINI, SOL],
    medium: [SOL, OPUS],
    hard: [OPUS, SOL],
    hardest: [OPUS],
    reviewers: [SOL, GEMINI, OPUS],
    judges: [OPUS, SOL],
    ...overrides,
  };
}

export function teamOptions(overrides: Partial<TeamOptions> = {}): TeamOptions {
  return {
    conductor: OPUS,
    routing: routingTable(),
    maxParallel: 4,
    reviewersPerTask: 2,
    maxReviewRounds: 3,
    passScore: 80,
    requirePlanApproval: false,
    requireFinalApproval: true,
    checkCommand: null,
    usageCutoffPercent: 90,
    ...overrides,
  };
}

export function plannedTask(id: string, overrides: Partial<PlannedTask> = {}): PlannedTask {
  return {
    id,
    title: id,
    brief: `Do ${id}.`,
    dependsOn: [],
    area: [],
    kind: "implement",
    difficulty: "medium",
    topology: "solo",
    acceptance: ["it works"],
    ...overrides,
  };
}

export type TaskOverrides = Partial<Omit<TeamTask, "planned">> & {
  planned?: Partial<PlannedTask>;
};

export function teamTask(
  id: string,
  status: TeamTaskStatus,
  overrides: TaskOverrides = {},
): TeamTask {
  const { planned, ...rest } = overrides;
  return {
    runId: "run-1",
    id,
    planned: plannedTask(id, planned),
    status,
    assignee: null,
    workerThreadIds: [],
    activeThreadId: null,
    branch: null,
    attempts: 0,
    reviewRound: 0,
    result: null,
    verdicts: [],
    escalation: null,
    updatedAt: "2026-12-06T00:00:00.000Z",
    ...rest,
  };
}

export function reviewVerdict(
  taskId: string,
  round: number,
  overrides: Partial<ReviewVerdict> = {},
): ReviewVerdict {
  return {
    id: `${taskId}-r${round}-${overrides.reviewer?.profileId ?? "v"}`,
    taskId,
    round,
    decision: "pass",
    score: 90,
    summary: "Looks right.",
    issues: [],
    reviewer: SOL,
    threadId: "thread-1",
    independent: true,
    at: "2026-12-06T00:00:00.000Z",
    ...overrides,
  };
}

export function teamRun(tasks: TeamTask[], overrides: Partial<TeamRun> = {}): TeamRun {
  return {
    id: "run-1",
    projectId: "project-1",
    goal: "Ship it",
    status: "running",
    options: teamOptions(),
    plan: { summary: "plan", tasks: tasks.map((task) => task.planned), risks: [] },
    feedback: [],
    conductorThreadId: null,
    baseRef: null,
    baseBranch: null,
    integrationBranch: null,
    summary: null,
    failure: null,
    createdAt: "2026-12-06T00:00:00.000Z",
    updatedAt: "2026-12-06T00:00:00.000Z",
    ...overrides,
  };
}

export interface SchedulerOverrides {
  runStatus?: TeamRun["status"];
  options?: Partial<TeamOptions>;
  active?: Partial<SchedulerInput["active"]>;
  routing?: Partial<RoutingContext>;
  slotLimit?: number;
}

function sessionTotals(active: SchedulerInput["active"]): Record<string, number> {
  const totals: Record<string, number> = {};
  for (const counts of [active.workers, active.reviewers, active.judges]) {
    for (const [profileId, count] of Object.entries(counts)) {
      totals[profileId] = (totals[profileId] ?? 0) + count;
    }
  }
  return totals;
}

/** A running run over `tasks`; open sessions feed `routing.activeSessions` unless overridden. */
export function schedulerInput(
  tasks: TeamTask[],
  overrides: SchedulerOverrides = {},
): SchedulerInput {
  const options = teamOptions(overrides.options);
  const active: SchedulerInput["active"] = {
    workers: {},
    reviewers: {},
    judges: {},
    merging: false,
    ...overrides.active,
  };
  return {
    run: teamRun(tasks, { status: overrides.runStatus ?? "running", options }),
    tasks,
    active,
    ...(overrides.slotLimit === undefined ? {} : { slotLimit: overrides.slotLimit }),
    routing: routingContext({
      activeSessions: sessionTotals(active),
      cutoffPercent: options.usageCutoffPercent,
      ...overrides.routing,
    }),
  };
}
