import type { ProviderCapabilities } from "../provider/capabilities.js";
import type { ProviderProfile } from "../provider/profiles.js";
import type { TurnItem } from "../provider/turnItems.js";
import type { TeamMessage, TeamOptions, TeamRun, TeamTask } from "../team/teamModel.js";
import type { PlannedTask, TeamPlan } from "../team/teamPlan.js";
import type { Project, RequestState, Run, Thread } from "../thread/threadModel.js";
import type {
  ProviderEntry,
  ShellSnapshot,
  TeamSnapshot,
  ThreadItem,
  ThreadSnapshot,
} from "./streams.js";

const model = { model: "opus" };
const modelRef = { profileId: "claude", model: "opus" };

export function project(id: string, name: string): Project {
  return {
    id,
    name,
    path: `C:/work/${id}`,
    checkCommand: null,
    defaultModel: null,
    defaultMode: "ask",
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
  };
}

export function thread(id: string, overrides: Partial<Thread> = {}): Thread {
  return {
    id,
    projectId: "p1",
    title: id,
    profileId: "claude",
    model,
    mode: "ask",
    status: "idle",
    worktree: null,
    nativeSessionId: null,
    parent: null,
    team: null,
    archived: false,
    pinned: false,
    scratch: false,
    scratchDir: null,
    lifecycle: "active",
    snoozedUntil: null,
    autoSettle: "default",
    sortOrder: 0,
    linkedPr: null,
    queuedCount: 0,
    tokens: null,
    lastError: null,
    lastRunId: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

export function run(id: string, ordinal: number, threadId = "t1"): Run {
  return {
    id,
    threadId,
    ordinal,
    status: "completed",
    input: { text: "go", attachments: [] },
    model,
    mode: "ask",
    checkpointRef: null,
    failure: null,
    tokens: null,
    queuedAt: "2026-12-01T00:00:00.000Z",
    startedAt: null,
    endedAt: null,
  };
}

export function message(id: string, text = id): TurnItem {
  return { id, status: "completed", type: "assistant_message", text, streaming: false };
}

export function threadItem(runId: string, id: string, text = id): ThreadItem {
  return { runId, item: message(id, text) };
}

export function request(
  id: string,
  status: RequestState["status"] = "open",
  threadId = "t1",
): RequestState {
  return {
    threadId,
    runId: "r1",
    request: {
      kind: "approval",
      id,
      subject: "command",
      title: "Run it",
      detail: "ls",
      options: [{ id: "yes", label: "Yes", kind: "allow_once" }],
      openedAt: "2026-12-01T00:00:00.000Z",
    },
    status,
    decision: null,
    resolvedAt: null,
  };
}

const capabilities: ProviderCapabilities = {
  permissionModes: ["ask"],
  supportsInterrupt: true,
  supportsResume: true,
  supportsFork: false,
  supportsSteer: false,
  supportsModelSwitch: true,
  supportsModeSwitch: true,
  supportsApprovals: true,
  supportsQuestions: false,
  supportsSystemPromptAppend: true,
  supportsMcpInjection: true,
  supportsImages: false,
  streamsCommandOutput: true,
  hasBackgroundWork: false,
  reportsQuota: false,
};

export function provider(id: string, label: string, enabled = true): ProviderEntry {
  const profile: ProviderProfile = {
    id,
    kind: "claude",
    label,
    binaryPath: null,
    enabled,
    lean: false,
    maxConcurrentSessions: 2,
  };
  return { profile, capabilities, status: null, quota: null };
}

const options: TeamOptions = {
  conductor: modelRef,
  routing: {
    easy: [modelRef],
    medium: [modelRef],
    hard: [modelRef],
    hardest: [modelRef],
    reviewers: [modelRef],
    judges: [modelRef],
  },
  maxParallel: 2,
  reviewersPerTask: 1,
  maxReviewRounds: 3,
  passScore: 80,
  requirePlanApproval: true,
  requireFinalApproval: true,
  checkCommand: null,
  usageCutoffPercent: 90,
};

function planned(id: string): PlannedTask {
  return {
    id,
    title: id,
    brief: `Do ${id}`,
    dependsOn: [],
    area: [],
    kind: "implement",
    difficulty: "easy",
    topology: "solo",
    acceptance: ["It works"],
  };
}

function plan(ids: string[]): TeamPlan {
  return { summary: "plan", tasks: ids.map(planned), risks: [] };
}

export function teamRun(
  id: string,
  createdAt = "2026-12-01T00:00:00.000Z",
  ids: string[] = [],
): TeamRun {
  return {
    id,
    projectId: "p1",
    goal: "Ship it",
    status: "running",
    options,
    plan: ids.length > 0 ? plan(ids) : null,
    feedback: [],
    conductorThreadId: null,
    baseRef: null,
    baseBranch: null,
    integrationBranch: null,
    summary: null,
    failure: null,
    createdAt,
    updatedAt: createdAt,
  };
}

export function teamTask(id: string, overrides: Partial<TeamTask> = {}, runId = "run1"): TeamTask {
  return {
    runId,
    id,
    planned: planned(id),
    status: "pending",
    assignee: null,
    workerThreadIds: [],
    activeThreadId: null,
    branch: null,
    attempts: 0,
    reviewRound: 0,
    result: null,
    verdicts: [],
    escalation: null,
    updatedAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

export function teamMessage(id: string, at: string, runId = "run1"): TeamMessage {
  return {
    id,
    runId,
    from: { role: "system", label: "Chorus", threadId: null },
    to: "all",
    text: id,
    at,
  };
}

export function emptyShell(): ShellSnapshot {
  return { projects: [], threads: [], teamRuns: [], providers: [] };
}

export function emptyThread(): ThreadSnapshot {
  return { thread: thread("t1"), runs: [], items: [], requests: [], hasOlder: false };
}

export function emptyTeam(ids: string[] = []): TeamSnapshot {
  return { run: teamRun("run1", undefined, ids), tasks: [], messages: [] };
}

export function itemKeys(state: ThreadSnapshot): string[] {
  return state.items.map((entry) => `${entry.runId}:${entry.item.id}`);
}
