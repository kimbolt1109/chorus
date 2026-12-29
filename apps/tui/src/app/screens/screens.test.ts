import { describe, expect, it, vi } from "vitest";

import { stripAnsi, visibleWidth } from "@/ui/ansi.js";
import { createTeamsScreen } from "./teams.js";
import { createCouncilsScreen } from "./councils.js";
import { createLayersScreen } from "./layers.js";
import { createWorkflowsScreen } from "./workflows.js";
import { createSchedulesScreen } from "./schedules.js";
import { createTimersScreen } from "./timers.js";
import { createUsageScreen } from "./usage.js";
import { createSettingsScreen } from "./settings.js";
import { createFilesScreen, createPullRequestsScreen } from "./workspace.js";
import { createAutomationStore } from "./automationStore.js";
import { fakeHost, press, SECTION_IDS } from "./testHost.js";

const thread = {
  id: "t1",
  projectId: "p1",
  title: "Refactor",
  profileId: "claude-default",
  model: { model: "opus-5" },
  mode: "ask" as const,
  status: "idle" as const,
  worktree: null,
  nativeSessionId: null,
  parent: null,
  team: null,
  archived: false,
  pinned: false,
  scratch: false,
  scratchDir: null,
  lifecycle: "active" as const,
  snoozedUntil: null,
  autoSettle: "default" as const,
  sortOrder: 0,
  linkedPr: null,
  queuedCount: 0,
  tokens: null,
  lastError: null,
  lastRunId: null,
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:00:00.000Z",
};

const project = {
  id: "p1",
  name: "Uriel",
  path: "C:/work/project",
  checkCommand: null,
  defaultModel: null,
  defaultMode: "ask" as const,
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:00:00.000Z",
};

/** A provider entry in the shape the shell stream delivers. */
function providerEntry(id = "claude-default", label = "Claude Code") {
  return {
    profile: {
      id,
      kind: "claude" as const,
      label,
      binaryPath: null,
      enabled: true,
      lean: false,
      maxConcurrentSessions: 2,
    },
    capabilities: {
      permissionModes: ["ask" as const],
      supportsInterrupt: true,
      supportsResume: true,
      supportsFork: true,
      supportsSteer: true,
      supportsModelSwitch: true,
      supportsModeSwitch: true,
      supportsApprovals: true,
      supportsQuestions: true,
      supportsSystemPromptAppend: true,
      supportsMcpInjection: false,
      supportsImages: true,
      streamsCommandOutput: true,
      hasBackgroundWork: false,
      reportsQuota: true,
    },
    status: {
      profileId: id,
      installed: true,
      version: "1.0.0",
      signedIn: "yes" as const,
      binaryPath: null,
      models: [{ id: "opus-5", label: "Opus", efforts: [], quotaPool: null }],
      warnings: [],
      checkedAt: "2026-12-01T10:00:00.000Z",
    },
    quota: null,
  };
}

function text(lines: string[]): string {
  return lines.map((line) => stripAnsi(line)).join("\n");
}

describe("teams screen", () => {
  const run = {
    id: "run-1",
    projectId: "p1",
    goal: "Add the ledger",
    status: "awaiting_plan_approval",
    options: {
      conductor: { model: "opus-5", profileId: "claude-default" },
      routing: { easy: [], medium: [], hard: [], hardest: [], reviewers: [], judges: [] },
      maxParallel: 2,
      reviewersPerTask: 1,
      maxReviewRounds: 2,
      passScore: 80,
      requirePlanApproval: true,
      requireFinalApproval: true,
      checkCommand: null,
      usageCutoffPercent: 90,
    },
    plan: { summary: "Two tasks", tasks: [] },
    feedback: [],
    conductorThreadId: "thread-c",
    baseRef: null,
    baseBranch: "main",
    integrationBranch: "team/ledger",
    summary: null,
    failure: null,
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:00:00.000Z",
  };

  it("lists runs and approves a plan with `a`", async () => {
    const fake = fakeHost({
      answers: { "teams.approvePlan": () => ({ ok: true }) },
      state: {
        shell: { projects: [project], threads: [], teamRuns: [run as never], providers: [] },
      },
    });
    const screen = createTeamsScreen(fake.host);
    await screen.enter();
    const view = text(screen.view(120, 20));
    expect(view).toContain("Add the ledger");
    expect(view).toContain("awaiting_plan_approval");
    expect(view).toContain("Conductor: opus-5");

    await screen.key({ kind: "insert", text: "a" }, press("a"));
    expect(fake.calls).toContainEqual({
      method: "teams.approvePlan",
      params: { runId: "run-1" },
    });
    expect(fake.toasts.at(-1)).toEqual({ kind: "success", text: "Plan approved." });
  });

  it("shows the workers' open questions while the run waits for final approval", async () => {
    const waiting = { ...run, status: "awaiting_final_approval", summary: "Ledger added." };
    const task = (id: string, title: string, openQuestions: string[]) => ({
      id,
      status: "merged",
      planned: { title },
      assignee: null,
      result: { summary: "done", filesChanged: [], checks: [], openQuestions },
    });
    const fake = fakeHost({
      answers: {},
      state: {
        shell: { projects: [project], threads: [], teamRuns: [waiting as never], providers: [] },
      },
      snapshots: {
        team: {
          run: waiting,
          tasks: [
            task("t1", "Store entries", ["May the ledger file drop its BOM? I assumed yes."]),
            task("t2", "Print totals", []),
          ],
          messages: [],
        },
      },
    });
    const screen = createTeamsScreen(fake.host);
    await screen.enter();
    screen.view(120, 30);
    const view = text(screen.view(120, 30));
    expect(view).toContain("Questions from workers:");
    expect(view).toContain("Store entries");
    expect(view.replace(/[│\s]+/g, " ")).toContain(
      "May the ledger file drop its BOM? I assumed yes.",
    );
    expect(view).toContain("Print totals");
  });

  it("opens the conductor thread on Enter and prompts for rejection feedback", async () => {
    const fake = fakeHost({
      answers: { "teams.rejectPlan": () => ({ ok: true }) },
      state: {
        shell: { projects: [project], threads: [], teamRuns: [run as never], providers: [] },
      },
    });
    const screen = createTeamsScreen(fake.host);
    await screen.enter();
    await screen.key({ kind: "open" }, press("enter"));
    expect(fake.openedThreads).toEqual(["thread-c"]);

    await screen.key({ kind: "insert", text: "x" }, press("x"));
    expect(fake.prompts.at(-1)?.command).toBe("reject");
    await screen.submit?.("reject", "Split the migration", undefined);
    expect(fake.calls).toContainEqual({
      method: "teams.rejectPlan",
      params: { runId: "run-1", feedback: "Split the migration" },
    });
  });

  it("asks how to finish and sends the chosen action", async () => {
    const awaiting = { ...run, status: "awaiting_final_approval" };
    const fake = fakeHost({
      answers: { "teams.finish": () => ({ commit: "abcdef1234567890", url: null }) },
      state: {
        shell: { projects: [project], threads: [], teamRuns: [awaiting as never], providers: [] },
      },
    });
    const screen = createTeamsScreen(fake.host);
    await screen.enter();
    await screen.key({ kind: "insert", text: "f" }, press("f"));
    expect(fake.forms.at(-1)?.command).toBe("finish");
    await screen.submit?.("finish", "", { action: "pull_request" });
    expect(fake.calls).toContainEqual({
      method: "teams.finish",
      params: { runId: "run-1", action: "pull_request" },
    });
    expect(fake.toasts.at(-1)?.text).toContain("abcdef12");
  });

  it("resumes a failed run with `u`, and only a failed one", async () => {
    const failure = { class: "provider_error", message: "Usage limit", retryable: true };
    for (const [status, resumed] of [
      ["failed", true],
      ["running", false],
    ] as const) {
      const shown = { ...run, status, failure } as never;
      const fake = fakeHost({
        answers: { "teams.resume": () => ({ ok: true }) },
        state: { shell: { projects: [project], threads: [], teamRuns: [shown], providers: [] } },
      });
      const screen = createTeamsScreen(fake.host);
      await screen.enter();
      expect(text(screen.view(140, 30))).toContain("u resume");

      await screen.key({ kind: "insert", text: "u" }, press("u"));

      const call = { method: "teams.resume", params: { runId: "run-1" } };
      expect(fake.calls.some((made) => made.method === call.method)).toBe(resumed);
      if (resumed) expect(fake.calls).toContainEqual(call);
      expect(fake.toasts.at(-1)?.kind).toBe(resumed ? "success" : "info");
    }
  });

  it("cancels a run with `c`, once the owner has said so", async () => {
    const fake = fakeHost({
      answers: { "teams.cancel": () => ({ ok: true }) },
      state: {
        shell: { projects: [project], threads: [], teamRuns: [run as never], providers: [] },
      },
    });
    const screen = createTeamsScreen(fake.host);
    await screen.enter();
    await screen.key({ kind: "insert", text: "c" }, press("c"));
    expect(fake.calls).toEqual([]);
    expect(fake.modals.at(-1)).toMatchObject({ kind: "confirm", command: "cancel" });
    await screen.submit?.("cancel", "", undefined);
    expect(fake.calls).toContainEqual({ method: "teams.cancel", params: { runId: "run-1" } });
  });
});

describe("councils screen", () => {
  const council = {
    id: "c1",
    projectId: null,
    groupId: null,
    question: "Which runtime?",
    context: null,
    format: "council",
    status: "decided",
    round: 1,
    maxVerificationRounds: 2,
    seats: [
      {
        seatId: "s1",
        label: "opus-5",
        role: "voice",
        status: "done",
        lens: null,
        threadId: null,
        absentReason: null,
      },
    ],
    plan: null,
    answers: [],
    critiques: [],
    verifications: [],
    decision: { seatId: "s1", round: 1, rawText: "Recommendation: Node", fallbackChair: false },
    error: null,
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:00:00.000Z",
  };

  /** What the list carries: enough for its row, without the answers and the decision. */
  function summary(id: string, question: string) {
    const { format, status, seats, createdAt } = council;
    return { id, question, format, status, seats, createdAt };
  }

  function getCouncil(params: unknown) {
    const { councilId } = params as { councilId: string };
    const rawText = `Recommendation: ${councilId === "c1" ? "Node" : "Postgres"}`;
    return { council: { ...council, id: councilId, decision: { ...council.decision, rawText } } };
  }

  it("lists councils, starts a new one and sends a follow-up", async () => {
    const fake = fakeHost({
      answers: {
        "councils.list": () => ({ councils: [summary("c1", "Which runtime?")], nextCursor: null }),
        "councils.get": getCouncil,
        "councils.start": () => council,
        "councils.followUp": () => council,
      },
    });
    const screen = createCouncilsScreen(fake.host);
    await screen.enter();
    const view = text(screen.view(120, 20));
    expect(view).toContain("Which runtime?");
    expect(view).not.toContain("older councils");
    await vi.waitFor(() => expect(text(screen.view(120, 20))).toContain("Recommendation: Node"));

    await screen.key({ kind: "insert", text: "n" }, press("n"));
    expect(fake.forms.at(-1)?.command).toBe("start");
    await screen.submit?.("start", "", { question: "Pick a database", format: "debate" });
    expect(fake.calls).toContainEqual({
      method: "councils.start",
      params: { question: "Pick a database", format: "debate" },
    });

    await screen.key({ kind: "insert", text: "f" }, press("f"));
    await screen.submit?.("followUp", "And the cache?", undefined);
    expect(fake.calls).toContainEqual({
      method: "councils.followUp",
      params: { councilId: "c1", question: "And the cache?" },
    });
  });

  it("loads older councils with `o` and the detail of the selected one only", async () => {
    const fake = fakeHost({
      answers: {
        "councils.list": (params) =>
          (params as { cursor?: string }).cursor === "c1"
            ? { councils: [summary("c2", "Which database?")], nextCursor: null }
            : { councils: [summary("c1", "Which runtime?")], nextCursor: "c1" },
        "councils.get": getCouncil,
      },
    });
    const screen = createCouncilsScreen(fake.host);
    const opened = () => fake.calls.filter(({ method }) => method === "councils.get");
    await screen.enter();
    await vi.waitFor(() => expect(text(screen.view(120, 30))).toContain("o older councils"));
    expect(text(screen.view(120, 30))).not.toContain("Which database?");

    await screen.key({ kind: "insert", text: "o" }, press("o"));
    const both = text(screen.view(120, 30));
    expect(both).toContain("Which runtime?");
    expect(both).toContain("Which database?");
    expect(both).not.toContain("o older councils");
    const listed = fake.calls.filter(({ method }) => method === "councils.list");
    expect(listed.map(({ params }) => params)).toEqual([
      { limit: 50 },
      { limit: 50 },
      { limit: 50, cursor: "c1" },
    ]);
    expect(
      opened().every(({ params }) => (params as { councilId: string }).councilId === "c1"),
    ).toBe(true);

    await screen.key({ kind: "move", delta: 1 }, press("j"));
    await vi.waitFor(() =>
      expect(text(screen.view(120, 30))).toContain("Recommendation: Postgres"),
    );
    expect(opened().at(-1)?.params).toEqual({ councilId: "c2" });
  });

  it("offers nothing older when a server without pages has sent every council", async () => {
    const fake = fakeHost({
      answers: { "councils.list": () => ({ councils: [council] }), "councils.get": getCouncil },
    });
    const screen = createCouncilsScreen(fake.host);
    await screen.enter();
    expect(text(screen.view(120, 30))).toContain("Which runtime?");
    expect(text(screen.view(120, 30))).not.toContain("o older councils");

    await screen.key({ kind: "insert", text: "o" }, press("o"));
    expect(fake.calls.filter(({ method }) => method === "councils.list")).toHaveLength(1);
  });

  it("says why a council's detail could not be read, and tries again on refresh", async () => {
    let broken = true;
    const fake = fakeHost({
      answers: {
        "councils.list": () => ({ councils: [summary("c1", "Which runtime?")], nextCursor: null }),
        "councils.get": (params) => {
          if (broken) throw new Error("Stored councils row is not valid JSON");
          return getCouncil(params);
        },
      },
    });
    const screen = createCouncilsScreen(fake.host);
    await screen.enter();
    await vi.waitFor(() =>
      expect(text(screen.view(120, 30))).toContain("Could not read this council"),
    );
    expect(text(screen.view(120, 30))).toContain("Which runtime?");

    broken = false;
    await screen.key({ kind: "insert", text: "r" }, press("r"));
    await vi.waitFor(() => expect(text(screen.view(120, 30))).toContain("Recommendation: Node"));
  });
});

describe("layers screen", () => {
  it("shows the topology and toggles GrokBot", async () => {
    const fake = fakeHost({
      answers: {
        "orchestration.topology": () => ({
          enabled: true,
          layers: [{ label: "Chief", healthy: true, activeCount: 1, detail: "Chief of staff" }],
          activeHandoffs: [],
          connectedConnectors: [
            {
              profileId: "claude",
              label: "Claude Code",
              kind: "claude",
              sprite: "claude",
              connected: true,
              readOnlyCapable: true,
            },
          ],
        }),
        "orchestration.scorecard": () => ({ entries: [] }),
        "preferences.get": () => ({ grokBotEnabled: true }),
        "preferences.update": () => ({}),
      },
    });
    const screen = createLayersScreen(fake.host);
    await screen.enter();
    expect(text(screen.view(120, 20))).toContain("Chief of staff");
    await screen.key({ kind: "insert", text: "g" }, press("g"));
    expect(fake.calls).toContainEqual({
      method: "preferences.update",
      params: { patch: { grokBotEnabled: false } },
    });
  });

  it.each([
    { shown: true, said: "GrokBot is off now. Press g to change it.", done: "GrokBot on." },
    { shown: false, said: "GrokBot is on now. Press g to change it.", done: "GrokBot off." },
  ])(
    "shows GrokBot as it is now before it changes one that was changed elsewhere ($shown)",
    async ({ shown, said, done }) => {
      let isOn = shown;
      const layer = { label: "Chief", healthy: true, activeCount: 1, detail: "Chief of staff" };
      const fake = fakeHost({
        answers: {
          "orchestration.topology": () => ({
            enabled: isOn,
            layers: isOn ? [layer] : [],
            activeHandoffs: [],
            connectedConnectors: [],
          }),
          "orchestration.scorecard": () => ({ entries: [] }),
          "preferences.get": () => ({ grokBotEnabled: isOn }),
          "preferences.update": (params) => {
            isOn = (params as { patch: { grokBotEnabled: boolean } }).patch.grokBotEnabled;
            return { grokBotEnabled: isOn };
          },
        },
      });
      const screen = createLayersScreen(fake.host);
      await screen.enter();
      const words = (on: boolean) => (on ? "Chief of staff" : "GrokBot off");
      expect(text(screen.view(120, 20))).toContain(words(shown));

      isOn = !shown;
      await screen.key({ kind: "insert", text: "g" }, press("g"));
      expect(isOn).toBe(!shown);
      expect(fake.toasts.at(-1)?.text).toBe(said);
      expect(text(screen.view(120, 20))).toContain(words(!shown));

      await screen.key({ kind: "insert", text: "g" }, press("g"));
      expect(isOn).toBe(shown);
      expect(fake.toasts.at(-1)?.text).toBe(done);
    },
  );
});

describe("workflows and schedules screens", () => {
  it("shows workflows, runs and open questions, and starts a workflow", async () => {
    const snapshot = {
      workflows: [
        {
          id: "wf1",
          name: "Nightly check",
          description: "",
          projectId: "p1",
          enabled: true,
          steps: [
            {
              id: "s1",
              title: "Run tests",
              kind: "command",
              command: "pnpm test",
              timeoutMs: 1000,
              retryDelaysMinutes: [],
            },
          ],
          triggers: [{ kind: "daily", time: "02:00" }],
          concurrencyCap: 1,
          tags: [],
          nextRunAt: null,
          lastRunAt: null,
          createdAt: "2026-12-01T10:00:00.000Z",
          updatedAt: "2026-12-01T10:00:00.000Z",
        },
      ],
      runs: [],
      questions: [],
      schedules: [],
      deliveries: [],
    };
    const fake = fakeHost({ answers: { "workflows.start": () => ({}) } });
    const store = createAutomationStore(fake.host);
    const screen = createWorkflowsScreen(fake.host, store);
    await screen.enter();
    // The store subscribes through the fake client, which never emits; feed the snapshot directly.
    (store as unknown as { snapshot: () => unknown }).snapshot = () => snapshot;
    await screen.enter();
    const view = text(screen.view(120, 20));
    expect(view).toContain("Nightly check");
    await screen.key({ kind: "insert", text: "s" }, press("s"));
    expect(fake.calls).toContainEqual({ method: "workflows.start", params: { workflowId: "wf1" } });
  });

  it("creates a scheduled task from the form", async () => {
    const fake = fakeHost({
      answers: { "schedules.save": () => ({}) },
      state: {
        shell: {
          projects: [project],
          threads: [],
          teamRuns: [],
          providers: [providerEntry()],
        },
      },
    });
    const store = createAutomationStore(fake.host);
    const screen = createSchedulesScreen(fake.host, store);
    await screen.enter();
    await screen.key({ kind: "insert", text: "n" }, press("n"));
    expect(fake.forms.at(-1)?.command).toMatch(/^create:p1:claude-default:opus-5$/);
    await screen.submit?.("create:p1:claude-default:opus-5", "", {
      name: "Morning brief",
      prompt: "Summarise the repo",
      when: "daily 09:00",
    });
    const save = fake.calls.find((call) => call.method === "schedules.save");
    expect(save?.params).toMatchObject({
      task: {
        name: "Morning brief",
        prompt: "Summarise the repo",
        schedule: { kind: "daily", time: "09:00" },
      },
    });
  });
});

describe("timers screen", () => {
  it("creates a timer and cancels one", async () => {
    const fake = fakeHost({
      answers: {
        "timers.list": () => ({ timers: [] }),
        "timers.targets": () => ({
          targets: [
            {
              handle: "thread:t1",
              kind: "thread",
              title: "Refactor",
              project: null,
              detail: null,
              connected: true,
              isCurrent: true,
            },
          ],
        }),
        "timers.create": () => ({}),
        "timers.cancelAll": () => ({ cancelled: 2 }),
      },
    });
    const screen = createTimersScreen(fake.host);
    await screen.enter();
    await screen.key({ kind: "insert", text: "n" }, press("n"));
    expect(fake.forms.at(-1)?.command).toBe("create");
    await screen.submit?.("create", "", { message: "Ping", minutes: "15", target: "Refactor" });
    expect(fake.calls).toContainEqual({
      method: "timers.create",
      params: {
        message: "Ping",
        targets: ["thread:t1"],
        trigger: { type: "in", delayMs: 900000 },
      },
    });
    await screen.key({ kind: "insert", text: "x" }, press("x"));
    expect(fake.modals.at(-1)?.kind).toBe("confirm");
    await screen.submit?.("cancelAll", "", undefined);
    expect(fake.calls).toContainEqual({ method: "timers.cancelAll", params: {} });
  });
});

describe("usage screen", () => {
  const amounts = {
    inputTokens: 1000,
    outputTokens: 500,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    reasoningTokens: 0,
    totalTokens: 1500,
    valueUsd: 1.25,
  };
  const summary = {
    range: "7d",
    generatedAt: "2026-12-21T10:00:00.000Z",
    totals: { ...amounts, sessions: 3, activeDays: 2, viaChorus: amounts },
    bySource: [
      {
        source: "claude_code",
        amounts,
        viaChorus: amounts,
        sessions: 3,
        coverage: {
          since: null,
          lastReadAt: null,
          detail: "per_message",
          viaChorusExactSince: null,
          note: null,
        },
      },
    ],
    byDay: [{ date: "2026-12-21", bySource: { claude_code: amounts } }],
    byModel: [{ source: "claude_code", model: "opus-5", amounts }],
    byProject: [],
    unpricedModels: [],
    scan: { running: false, lastFinishedAt: null },
  };

  it("renders totals, tools and a day bar, and switches range", async () => {
    const fake = fakeHost({
      answers: {
        "usage.summary": () => summary,
        "usage.rescan": () => ({ running: true, lastFinishedAt: null }),
      },
    });
    const screen = createUsageScreen(fake.host);
    await screen.enter();
    const view = text(screen.view(120, 24));
    expect(view).toContain("Total 1,500 tokens");
    expect(view).toContain("$1.25");
    expect(view).toContain("claude code");
    expect(view).toContain("█");
    await screen.key({ kind: "insert", text: "3" }, press("3"));
    expect(
      fake.calls.some(
        (call) =>
          call.method === "usage.summary" && (call.params as { range: string }).range === "30d",
      ),
    ).toBe(true);
    await screen.key({ kind: "insert", text: "s" }, press("s"));
    expect(fake.calls).toContainEqual({ method: "usage.rescan", params: {} });
  });
});

describe("settings screen", () => {
  const preferences = {
    theme: "system",
    streaming: "turn",
    sendKey: "enter",
    defaultProfileId: null,
    defaultMode: "ask",
    keybindings: {},
    toolDisplay: "all",
    announcements: "status",
    windowTitlePrefix: true,
    diffLayout: "unified",
    diffHideWhitespace: false,
    colorblindDiff: false,
    panelMotionMs: 160,
    autoSettleDays: 7,
    keepThreadsWithPr: true,
    boringSidebar: false,
    workingSection: false,
    performanceProfile: "balanced",
    usageRetentionDays: 92,
    customPrices: {},
    groups: [],
    defaultGroupId: null,
    favoriteModels: [],
    recentModels: [],
    grokBotEnabled: true,
    leanTeamAgents: true,
    startMcpWhenUsed: true,
    mcpServerModes: {},
    remote: { enabled: false, host: "0.0.0.0", port: 4317 },
  };

  it("lists providers, backends and preferences, and toggles a preference on Enter", async () => {
    const fake = fakeHost({
      answers: {
        "backends.list": () => ({ clis: [] }),
        "preferences.get": () => preferences,
        "devices.list": () => [],
        "preferences.update": () => ({}),
      },
      state: {
        shell: {
          projects: [],
          threads: [],
          teamRuns: [],
          providers: [providerEntry()],
        },
      },
    });
    const screen = createSettingsScreen(fake.host);
    await screen.enter();
    const view = text(screen.view(120, 24));
    expect(view).toContain("Claude Code");
    expect(view).toContain("announcements");
    // Move to the first preference row: the provider row is first, then announcements.
    await screen.key({ kind: "move", delta: 1 }, press("j"));
    await screen.key({ kind: "open" }, press("enter"));
    expect(fake.calls).toContainEqual({
      method: "preferences.update",
      params: { patch: { announcements: "status_and_messages" } },
    });
  });

  it("says what letting a terminal join opens, before it is switched on", async () => {
    const fake = fakeHost({
      answers: {
        "backends.list": () => ({ clis: [] }),
        "preferences.get": () => ({ ...preferences, terminalJoin: false }),
        "devices.list": () => [],
        "preferences.update": () => ({}),
      },
    });
    const screen = createSettingsScreen(fake.host);
    await screen.enter();
    for (let row = 0; row < 40; row += 1) {
      if (text(screen.view(140, 60)).includes("Any program that runs as you")) break;
      await screen.key({ kind: "move", delta: 1 }, press("j"));
    }
    const view = text(screen.view(140, 60)).replace(/\s+/g, " ");
    expect(view).toContain("Let a terminal on this computer join");
    expect(view).toContain("could then read the key");
    await screen.key({ kind: "open" }, press("enter"));
    expect(fake.calls).toContainEqual({
      method: "preferences.update",
      params: { patch: { terminalJoin: true } },
    });
  });

  it("asks what the phone may do before it makes a pairing code", async () => {
    const fake = fakeHost({
      answers: {
        "backends.list": () => ({ clis: [] }),
        "preferences.get": () => preferences,
        "devices.list": () => [],
        "devices.createPairingCode": (params) => ({
          code: "K7Q-4XM",
          expiresAt: "2026-12-27T10:05:00.000Z",
          urls: ["http://192.168.1.20:4317/pair"],
          ...(params as object),
        }),
      },
      state: { screen: "settings" },
    });
    const screen = createSettingsScreen(fake.host);
    await screen.enter();
    await screen.key({ kind: "insert", text: "n" }, press("n"));
    const form = fake.forms.at(-1);
    expect(form?.fields.map((field) => field.choices)).toEqual([["Can edit", "View only"]]);
    expect(fake.calls.map((call) => call.method)).not.toContain("devices.createPairingCode");

    // The workbench closes the form before it hands over the answer.
    fake.patch({ modal: null });
    await screen.submit?.(form?.command ?? "", "", { access: "View only" });
    expect(fake.calls.at(-1)).toEqual({
      method: "devices.createPairingCode",
      params: { permissions: { filesystemWrite: false } },
    });
    const notice = fake.modals.at(-1);
    const rows = notice?.kind === "notice" ? notice.rows.join("\n") : "";
    expect(rows).toContain("Code: K7Q-4XM");
    expect(rows).toContain("View only: The phone can read everything");
    expect(rows).toContain("This link is not encrypted.");
  });
});

describe("files screen", () => {
  it("searches, reads and saves through the editor hook", async () => {
    const fake = fakeHost({
      answers: {
        "files.search": () => [{ path: "src/a.ts", kind: "file" }],
        "files.read": () => ({
          text: "const a = 1;",
          truncated: false,
          binary: false,
          mtimeMs: 123,
        }),
        "files.write": () => ({ ok: true, mtimeMs: 456 }),
      },
      state: { thread: { thread, runs: [], items: [], requests: [], hasOlder: false } as never },
    });
    fake.host.editText = async () => "const a = 2;";
    const screen = createFilesScreen(fake.host);
    await screen.enter();
    await screen.key({ kind: "insert", text: "/" }, press("/"));
    expect(fake.prompts.at(-1)?.command).toBe("search");
    await screen.submit?.("search", "a.ts", undefined);
    const view = text(screen.view(120, 24));
    expect(view).toContain("src/a.ts");
    expect(view).toContain("const a = 1;");
    await screen.key({ kind: "insert", text: "e" }, press("e"));
    expect(fake.calls).toContainEqual({
      method: "files.write",
      params: {
        projectId: "p1",
        threadId: "t1",
        path: "src/a.ts",
        text: "const a = 2;",
        expectedMtimeMs: 123,
      },
    });
  });

  /** The Files screen with `notes.md` selected; `disk` is the file as the server sees it. */
  async function openNotes(write: () => unknown) {
    const disk = { text: "old", truncated: false, binary: false, mtimeMs: 1 };
    const fake = fakeHost({
      answers: {
        "files.search": () => [{ path: "notes.md", kind: "file" }],
        "files.read": () => ({ ...disk }),
        "files.write": write,
      },
      state: {
        screen: "files",
        thread: { thread, runs: [], items: [], requests: [], hasOlder: false } as never,
      },
    });
    const screen = createFilesScreen(fake.host);
    await screen.enter();
    await screen.submit?.("search", "notes", undefined);
    expect(text(screen.view(120, 24))).toContain("old");
    return { fake, disk, edit: () => screen.key({ kind: "insert", text: "e" }, press("e")) };
  }

  it("edits the file as it is now, not as it was when it was shown", async () => {
    const { fake, disk, edit } = await openNotes(() => ({ ok: true, mtimeMs: 3 }));
    Object.assign(disk, { text: "changed by an agent", mtimeMs: 2 });
    const editText = vi.fn(async () => "changed by both");
    fake.host.editText = editText;
    await edit();
    expect(editText).toHaveBeenCalledExactlyOnceWith("notes.md", "changed by an agent");
    expect(fake.calls).toContainEqual({
      method: "files.write",
      params: {
        projectId: "p1",
        threadId: "t1",
        path: "notes.md",
        text: "changed by both",
        expectedMtimeMs: 2,
      },
    });
  });

  it("keeps the text of a save that was refused, and says where it is", async () => {
    const { fake, edit } = await openNotes(() => {
      throw new Error("File changed on disk since it was opened.");
    });
    fake.host.editText = async () => "an hour of work";
    await edit();
    expect(fake.keptEdits).toEqual([{ title: "notes.md", text: "an hour of work" }]);
    const notice = fake.modals.at(-1);
    const rows = notice?.kind === "notice" ? notice.rows.join("\n") : "";
    expect(rows).toContain("File changed on disk since it was opened.");
    expect(rows).toContain("C:/temp/kept/notes.md");
    expect(fake.toasts).toEqual([]);
  });

  it("opens one editor however often the key is pressed", async () => {
    const { fake, edit } = await openNotes(() => ({ ok: true, mtimeMs: 3 }));
    const editText = vi.fn(async () => null);
    fake.host.editText = editText;
    await Promise.all([edit(), edit()]);
    expect(editText).toHaveBeenCalledOnce();
    await edit();
    expect(editText).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["was cut by the server", { text: "first part", truncated: true, binary: false }, "too large"],
    ["is binary", { text: "", truncated: false, binary: true }, "binary"],
  ])("does not edit a file that %s", async (_name, content, reason) => {
    const fake = fakeHost({
      answers: {
        "files.search": () => [{ path: "data/big.log", kind: "file" }],
        "files.read": () => ({ ...content, mtimeMs: 123 }),
        "files.write": () => ({ ok: true, mtimeMs: 456 }),
      },
      state: { thread: { thread, runs: [], items: [], requests: [], hasOlder: false } as never },
    });
    const editText = vi.fn(async () => "first part, edited");
    fake.host.editText = editText;
    const screen = createFilesScreen(fake.host);
    await screen.enter();
    await screen.submit?.("search", "big", undefined);
    screen.view(120, 24);
    await screen.key({ kind: "insert", text: "e" }, press("e"));
    expect(editText).not.toHaveBeenCalled();
    expect(fake.calls.map((call) => call.method)).not.toContain("files.write");
    expect(fake.toasts.at(-1)?.text).toContain(reason);
  });
});

describe("pull request screen", () => {
  it("lists, comments and merges", async () => {
    const summary = {
      number: 7,
      title: "Add ledger",
      state: "OPEN",
      draft: false,
      url: "https://example.test/pr/7",
      headRefName: "feat/ledger",
      baseRefName: "main",
      author: "me",
      updatedAt: "2026-12-21T10:00:00.000Z",
    };
    const fake = fakeHost({
      answers: {
        "git.listPullRequests": () => ({ available: true, reason: null, items: [summary] }),
        "git.getPullRequest": () => ({
          ...summary,
          body: "",
          mergeable: "MERGEABLE",
          additions: 10,
          deletions: 2,
          changedFiles: 1,
          checks: [],
          comments: [],
          commits: [],
          files: [],
        }),
        "git.commentPullRequest": () => ({ ok: true }),
        "git.mergePullRequest": () => ({ ok: true }),
      },
      state: { thread: { thread, runs: [], items: [], requests: [], hasOlder: false } as never },
    });
    const screen = createPullRequestsScreen(fake.host);
    await screen.enter();
    const view = text(screen.view(120, 24));
    expect(view).toContain("#7 Add ledger");
    await screen.key({ kind: "insert", text: "c" }, press("c"));
    await screen.submit?.("comment", "Looks good", undefined);
    expect(fake.calls).toContainEqual({
      method: "git.commentPullRequest",
      params: { projectId: "p1", threadId: "t1", number: 7, body: "Looks good" },
    });
    await screen.key({ kind: "insert", text: "m" }, press("m"));
    await screen.submit?.("merge", "", { method: "squash" });
    expect(fake.calls).toContainEqual({
      method: "git.mergePullRequest",
      params: { projectId: "p1", threadId: "t1", number: 7, method: "squash" },
    });
  });

  describe("when a comment is refused", () => {
    /**
     * Two pull requests, the first one selected, and a comment on it that waits for `refuse`. The
     * server refuses this one and as many after it as there are further reasons.
     */
    async function refuseFirst(...furtherReasons: string[]) {
      const reasons = ["GitHub is down", ...furtherReasons];
      let refuse = (): void => undefined;
      const fake = fakeHost({
        answers: {
          "git.listPullRequests": () => ({
            available: true,
            reason: null,
            items: [{ number: 7 }, { number: 8 }],
          }),
          "git.commentPullRequest": async () => {
            const isFirst = reasons.length > furtherReasons.length;
            const reason = reasons.shift();
            if (reason === undefined) return { ok: true };
            if (isFirst) await new Promise<void>((resolve) => (refuse = resolve));
            throw new Error(reason);
          },
        },
        state: {
          screen: "pullRequests",
          thread: { thread, runs: [], items: [], requests: [], hasOlder: false } as never,
        },
      });
      const screen = createPullRequestsScreen(fake.host);
      await screen.enter();
      const pressC = () => screen.key({ kind: "insert", text: "c" }, press("c"));
      const down = () => screen.key({ kind: "move", delta: 1 }, press("j"));
      await pressC();
      fake.patch({ modal: null });
      const posting = screen.submit!("comment", "Looks good");
      const commented = () =>
        fake.calls
          .filter(({ method }) => method === "git.commentPullRequest")
          .map(({ params }) => (params as { number: number }).number);
      return { fake, screen, pressC, down, posting, refuse: () => refuse(), commented };
    }

    it("asks again with the text, for the pull request it was written for", async () => {
      const { fake, screen, down, posting, refuse, commented } = await refuseFirst();
      await down();
      refuse();
      await posting;
      expect(fake.prompts.at(-1)).toMatchObject({
        title: "Comment on pull request #7",
        label: "Not posted: GitHub is down",
        initial: "Looks good",
      });

      await screen.submit?.("comment", "Looks good");
      expect(commented()).toEqual([7, 7]);
      expect(fake.toasts.at(-1)).toEqual({ kind: "success", text: "Comment posted." });
    });

    it("keeps the text for the next comment there when another dialog is open by then", async () => {
      const { fake, screen, pressC, down, posting, refuse, commented } = await refuseFirst();
      await down();
      await pressC();
      refuse();
      await posting;
      expect(fake.prompts.map(({ initial }) => initial)).toEqual(["", ""]);
      expect(fake.toasts.at(-1)?.text).toBe(
        "Comment on #7 not posted, press c on it to try again: GitHub is down",
      );

      await screen.submit?.("comment", "On the other one");
      await screen.key({ kind: "move", delta: -1 }, press("k"));
      await pressC();
      expect(fake.prompts.at(-1)).toMatchObject({
        label: "Not posted: GitHub is down",
        initial: "Looks good",
      });
      await screen.submit?.("comment", "Looks good");
      expect(commented()).toEqual([7, 8, 7]);

      await pressC();
      expect(fake.prompts.at(-1)?.initial).toBe("");
    });

    it("is not lost to a second comment there that was begun before the answer", async () => {
      const { fake, screen, pressC, posting, refuse } = await refuseFirst();
      await pressC();
      refuse();
      await posting;
      await screen.submit?.("comment", "One more thing");
      await pressC();
      expect(fake.prompts.at(-1)?.initial).toBe("Looks good");
    });

    it("keeps the refused comments of several pull requests, each with its reason", async () => {
      const { fake, screen, pressC, down, posting, refuse } = await refuseFirst("It is locked");
      const escape = () => fake.patch({ modal: null });
      refuse();
      await posting;
      escape();
      await down();
      await pressC();
      escape();
      await screen.submit?.("comment", "On the other one");
      escape();

      await pressC();
      expect(fake.prompts.at(-1)).toMatchObject({
        label: "Not posted: It is locked",
        initial: "On the other one",
      });
      escape();
      await screen.key({ kind: "move", delta: -1 }, press("k"));
      await pressC();
      expect(fake.prompts.at(-1)).toMatchObject({
        label: "Not posted: GitHub is down",
        initial: "Looks good",
      });
    });

    it("keeps two refused comments on one pull request, and offers the second after the first", async () => {
      const { fake, screen, pressC, posting, refuse, commented } = await refuseFirst("Still down");
      await pressC();
      refuse();
      await posting;
      fake.patch({ modal: null });
      await screen.submit?.("comment", "One more thing");
      fake.patch({ modal: null });

      await pressC();
      expect(fake.prompts.at(-1)?.initial).toBe("Looks good");
      await screen.submit?.("comment", "Looks good");
      fake.patch({ modal: null });
      await pressC();
      expect(fake.prompts.at(-1)).toMatchObject({
        label: "Not posted: Still down",
        initial: "One more thing",
      });
      expect(commented()).toEqual([7, 7, 7]);
    });

    it("does not offer a refused comment again while it is being posted", async () => {
      const { fake, screen, pressC, posting, refuse } = await refuseFirst();
      refuse();
      await posting;
      const again = screen.submit?.("comment", "Looks good");
      await pressC();
      expect(fake.prompts.at(-1)).toMatchObject({ label: "Your comment", initial: "" });
      await again;
    });
  });
});

describe("every section", () => {
  it("fills the given rectangle", async () => {
    const fake = fakeHost({ answers: {} });
    const screens = [
      createTeamsScreen(fake.host),
      createCouncilsScreen(fake.host),
      createLayersScreen(fake.host),
      createTimersScreen(fake.host),
      createUsageScreen(fake.host),
      createSettingsScreen(fake.host),
      createFilesScreen(fake.host),
      createPullRequestsScreen(fake.host),
    ];
    for (const screen of screens) {
      expect(SECTION_IDS).toContain(screen.id);
      const lines = screen.view(100, 18);
      expect(lines).toHaveLength(18);
      for (const line of lines) expect(visibleWidth(line)).toBe(100);
    }
  });
});
