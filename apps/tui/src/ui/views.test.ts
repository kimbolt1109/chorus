import {
  renderDotSpriteBraille,
  renderDotSpriteInline,
  type ProviderEntry,
  type RequestState,
  type TeamRun,
  type Thread,
} from "@chorus/core";
import { describe, expect, it } from "vitest";

import { stripAnsi } from "./ansi.js";
import {
  renderHeader,
  renderHelpOverlay,
  renderScreen,
  renderThreadsView,
  renderTodayView,
} from "./views.js";
import { createInitialTuiState, type TuiState } from "./viewState.js";

function makeSampleProviders(): ProviderEntry[] {
  return [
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
    {
      profile: {
        id: "codex",
        kind: "codex",
        label: "Codex",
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
      status: null,
      quota: null,
    },
  ];
}

function makeSampleState(): TuiState {
  const providers = makeSampleProviders();
  const thread: Thread = {
    id: "thread-1",
    projectId: "proj-1",
    title: "Refactor auth guard",
    profileId: "claude",
    model: { model: "sonnet" },
    mode: "ask",
    status: "waiting",
    worktree: { path: "/tmp/wt", branch: "feat/auth", baseRef: "HEAD" },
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
    tokens: { inputTokens: 1200, outputTokens: 400 },
    lastError: null,
    lastRunId: null,
    createdAt: "2026-12-09T00:00:00.000Z",
    updatedAt: "2026-12-09T00:00:00.000Z",
  };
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
    shell: {
      projects: [],
      threads: [thread],
      teamRuns: [teamRun],
      providers,
    },
  };
}

describe("views", () => {
  it("renders header with Uriel 2-line Braille sprite, tabs, and connection status", () => {
    const header = stripAnsi(renderHeader(makeSampleState(), { width: 96, noColor: true }));
    const [top, bottom] = renderDotSpriteBraille("uriel", "needs_you");

    expect(header).toContain(top);
    expect(header).toContain(bottom);
    expect(header).toContain("URIEL");
    expect(header).toContain("● connected");
    expect(header).toContain("[1] Today");
    expect(header).toContain("[2] Threads");
    expect(header).toContain("[3] Council/Fugu");
    expect(header).toContain("[4] Team");
    expect(header).toContain("[5] Connectors");
    expect(header).toContain("[6] Usage");
  });

  it("renders Today view with Needs You approvals, dot sprites (no initials), threads, and teams", () => {
    const out = stripAnsi(renderTodayView(makeSampleState(), { width: 96, noColor: true }));
    expect(out).toContain("Needs You (1)");
    expect(out).toContain("[a] Allow");
    expect(out).toContain("[d] Deny");
    expect(out).toContain("Refactor auth guard");
    expect(out).toContain("Ship Uriel TUI");
    expect(out).toContain(renderDotSpriteInline("claude", "needs_you"));
    expect(out).not.toMatch(/\b(Cl|Cx|Ag)\b/);
  });

  it("says in the Today view where an approval runs and why the agent asks", () => {
    const state = makeSampleState();
    const [thread] = state.shell.threads;
    const open: RequestState = {
      threadId: thread!.id,
      runId: "run-1",
      request: {
        kind: "approval",
        id: "ask-1",
        subject: "command",
        title: "Run command",
        detail: "npm run clean",
        cwd: "/owners/other",
        reason: "The build is stale",
        leavesSandbox: true,
        options: [],
        openedAt: "2026-12-28T00:00:00.000Z",
      },
      status: "open",
      decision: null,
      resolvedAt: null,
    };
    const shown = { thread: thread!, runs: [], items: [], requests: [open], hasOlder: false };
    const out = stripAnsi(
      renderTodayView(
        { ...state, threadsById: { [thread!.id]: shown } },
        { width: 96, noColor: true },
      ),
    );
    expect(out).toContain("Run command — npm run clean");
    expect(out).toContain("Runs in /owners/other, outside this project");
    expect(out).toContain("Asks to run outside the sandbox");
    expect(out).toContain("Reason given: The build is stale");
  });

  it("renders Threads view and Help overlay deterministically", () => {
    const threadsOut = stripAnsi(
      renderThreadsView(makeSampleState(), { width: 96, noColor: true }),
    );
    expect(threadsOut).toContain("Threads (1)");
    expect(threadsOut).toContain("Selected Thread");
    expect(threadsOut).toContain("feat/auth");

    const helpOut = stripAnsi(renderHelpOverlay({ width: 96, noColor: true }));
    expect(helpOut).toContain("Uriel Keyboard Help (?)");
    expect(helpOut).toContain("[1]-[6]");

    const screenHelp = stripAnsi(
      renderScreen({ ...makeSampleState(), helpOpen: true }, { width: 96, noColor: true }),
    );
    expect(screenHelp).toContain("Uriel Keyboard Help (?)");
  });
});
