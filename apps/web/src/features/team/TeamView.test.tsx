import type {
  ProviderEntry,
  ShellSnapshot,
  TeamMessage,
  TeamPlan,
  TeamRun,
  TeamSnapshot,
  TeamTask,
} from "@chorus/core";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { RpcProvider } from "@/features/sync/RpcProvider";
import { rpcFixture } from "@/lib/rpc/rpc.fixtures";
import { ToastProvider } from "@/ui/overlays/ToastProvider";

import { TeamView } from "./TeamView";

function makeProviders(): ProviderEntry[] {
  return [
    {
      profile: {
        id: "claude",
        kind: "claude",
        label: "Claude",
        binaryPath: null,
        enabled: true,
        lean: false,
        maxConcurrentSessions: 2,
      },
      capabilities: {
        permissionModes: ["plan", "ask", "full"],
        supportsInterrupt: true,
        supportsResume: true,
        supportsFork: false,
        supportsSteer: false,
        supportsModelSwitch: true,
        supportsModeSwitch: true,
        supportsApprovals: true,
        supportsQuestions: true,
        supportsSystemPromptAppend: true,
        supportsMcpInjection: true,
        supportsImages: true,
        streamsCommandOutput: true,
        hasBackgroundWork: false,
        reportsQuota: true,
      },
      status: {
        profileId: "claude",
        installed: true,
        version: "2.1.0",
        signedIn: "yes",
        binaryPath: "/usr/bin/claude",
        models: [{ id: "opus-5.5", label: "opus-5.5", efforts: ["low", "high"], quotaPool: null }],
        warnings: [],
        checkedAt: "2026-12-06T10:00:00.000Z",
      },
      quota: {
        profileId: "claude",
        windows: [
          {
            id: "w1",
            label: "5h window",
            usedPercent: 45,
            resetsAt: "2026-12-06T15:00:00.000Z",
            pool: null,
          },
        ],
        readAt: "2026-12-06T10:00:00.000Z",
        source: "cli-call",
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
        permissionModes: ["ask", "full"],
        supportsInterrupt: true,
        supportsResume: true,
        supportsFork: false,
        supportsSteer: true,
        supportsModelSwitch: true,
        supportsModeSwitch: true,
        supportsApprovals: true,
        supportsQuestions: true,
        supportsSystemPromptAppend: true,
        supportsMcpInjection: true,
        supportsImages: true,
        streamsCommandOutput: true,
        hasBackgroundWork: false,
        reportsQuota: true,
      },
      status: {
        profileId: "codex",
        installed: true,
        version: "0.173.0",
        signedIn: "yes",
        binaryPath: "/usr/bin/codex",
        models: [
          { id: "gpt-6.2-sol", label: "gpt-6.2-sol", efforts: ["low", "high"], quotaPool: null },
        ],
        warnings: [],
        checkedAt: "2026-12-06T10:00:00.000Z",
      },
      quota: null,
    },
  ];
}

function makePlan(): TeamPlan {
  return {
    summary: "Two-wave implementation plan with dependency ordering.",
    risks: ["Task 2 modifies shared stream constants."],
    tasks: [
      {
        id: "t1",
        title: "Add drain guard",
        brief: "Implement backpressure pause threshold.",
        dependsOn: [],
        area: ["apps/server"],
        kind: "implement",
        difficulty: "medium",
        topology: "solo",
        acceptance: ["Server pauses replay loop above 1 MiB"],
      },
      {
        id: "t2",
        title: "Throttle integration test",
        brief: "Add throttled slow-client test suite.",
        dependsOn: ["t1"],
        area: ["apps/web"],
        kind: "test",
        difficulty: "hard",
        topology: "best_of_n",
        n: 2,
        acceptance: ["Uses fake timers instead of real setTimeout"],
      },
    ],
  };
}

function makeSnapshot(
  status: TeamRun["status"] = "running",
  patch?: Partial<TeamSnapshot>,
): TeamSnapshot {
  const plan = makePlan();
  const t1 = plan.tasks[0]!;
  const t2 = plan.tasks[1]!;
  const tasks: TeamTask[] = [
    {
      runId: "run-1",
      id: "task-1",
      planned: t1,
      status: "running",
      assignee: { profileId: "claude", model: "opus-5.5" },
      workerThreadIds: ["th-w1"],
      activeThreadId: "th-w1",
      branch: "chorus/t1",
      attempts: 1,
      reviewRound: 0,
      result: null,
      verdicts: [],
      escalation: null,
      updatedAt: "2026-12-06T10:10:00.000Z",
    },
    {
      runId: "run-1",
      id: "task-2",
      planned: t2,
      status: "escalated",
      assignee: { profileId: "codex", model: "gpt-6.2-sol" },
      workerThreadIds: ["th-w2"],
      activeThreadId: "th-w2",
      branch: "chorus/t2",
      attempts: 2,
      reviewRound: 1,
      result: {
        summary: "Added test fixture.",
        filesChanged: ["api/wsHandler.slow.test.ts"],
        checks: [{ command: "pnpm test", passed: true }],
        openQuestions: [],
      },
      verdicts: [
        {
          id: "v-1",
          taskId: "task-2",
          round: 1,
          reviewer: { profileId: "claude", model: "opus-5.5" },
          threadId: "th-rev-1",
          independent: true,
          at: "2026-12-06T10:12:00.000Z",
          decision: "fail",
          score: 71,
          summary: "Depends on real timers.",
          issues: [
            {
              severity: "blocker",
              file: "api/wsHandler.slow.test.ts",
              line: 44,
              description: "Uses real setTimeout.",
            },
            {
              severity: "blocker",
              file: "api/wsHandler.slow.test.ts",
              line: 80,
              description: "Unbounded wait loop.",
            },
          ],
        },
      ],
      escalation: "Needs guidance on fake timers.",
      updatedAt: "2026-12-06T10:12:00.000Z",
    },
  ];
  const messages: TeamMessage[] = [
    {
      id: "m-1",
      runId: "run-1",
      from: { role: "conductor", label: "Conductor", threadId: "th-cond" },
      to: "all",
      text: "Starting wave 1.",
      at: "2026-12-06T10:01:00.000Z",
    },
  ];
  const run: TeamRun = {
    id: "run-1",
    projectId: "chorus",
    goal: "Resume and backpressure for the event stream",
    status,
    options: {
      conductor: { profileId: "claude", model: "opus-5.5" },
      routing: {
        easy: [{ profileId: "claude", model: "opus-5.5" }],
        medium: [{ profileId: "claude", model: "opus-5.5" }],
        hard: [{ profileId: "codex", model: "gpt-6.2-sol" }],
        hardest: [{ profileId: "claude", model: "opus-5.5" }],
        reviewers: [{ profileId: "claude", model: "opus-5.5" }],
        judges: [{ profileId: "claude", model: "opus-5.5" }],
      },
      maxParallel: 3,
      reviewersPerTask: 2,
      maxReviewRounds: 3,
      passScore: 80,
      requirePlanApproval: true,
      requireFinalApproval: true,
      checkCommand: "pnpm run test",
      usageCutoffPercent: 85,
    },
    plan,
    feedback: [],
    conductorThreadId: "th-cond",
    baseRef: "abc123",
    baseBranch: "main",
    integrationBranch: "chorus/run-1/integration",
    summary:
      "### Combined outcome\n\nAll tasks merged cleanly.\n\n- Replay cursor preserved in `streams.ts`\n- Slow client test uses fake timers",
    failure: null,
    createdAt: "2026-12-06T10:00:00.000Z",
    updatedAt: "2026-12-06T10:20:00.000Z",
  };
  return { run, tasks, messages, ...patch };
}

function mountTeam(snapshot: TeamSnapshot) {
  const fixture = rpcFixture();
  const providers = makeProviders();
  const shell: ShellSnapshot = {
    projects: [
      {
        id: "chorus",
        name: "chorus",
        path: "C:/work/chorus",
        checkCommand: null,
        defaultModel: null,
        defaultMode: "ask",
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-06T10:00:00.000Z",
      },
    ],
    threads: [],
    teamRuns: [snapshot.run],
    providers,
  };

  render(
    <RpcProvider client={fixture.client}>
      <ToastProvider>
        <TeamView runId={snapshot.run.id} />
      </ToastProvider>
    </RpcProvider>,
  );

  act(() => {
    fixture.socket().open();
    for (const entry of fixture.frames) {
      if (entry.t !== "sub") continue;
      const data = entry.topic.kind === "shell" ? shell : snapshot;
      fixture.socket().receive({ t: "snap", sub: entry.id, seq: 1, data });
      fixture.socket().receive({ t: "sync", sub: entry.id, seq: 1 });
    }
  });

  return { ...fixture, user: userEvent.setup() };
}

describe("TeamView", () => {
  beforeEach(() => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("renders 4-phase stepper, switches By status / By agent / Graph, and shows accessible blockers & verdicts", async () => {
    const { user, client } = mountTeam(makeSnapshot("running"));
    try {
      const phasesNav = screen.getByRole("navigation", { name: "Run phases" });
      const steps = within(phasesNav).getAllByRole("listitem");
      expect(steps).toHaveLength(4);
      expect(steps[1]?.getAttribute("aria-current")).toBe("step");
      expect(steps[0]?.textContent).toContain("(completed)");
      expect(steps[1]?.textContent).toContain("(current)");

      expect(screen.getByLabelText("2 blockers")).toBeTruthy();
      expect(screen.getByText("best of 2")).toBeTruthy();

      const verdictMeter = screen.getByRole("meter", { name: /Claude review score/ });
      expect(verdictMeter.getAttribute("aria-valuenow")).toBe("71");
      expect(screen.getByText("api/wsHandler.slow.test.ts:44")).toBeTruthy();

      await user.click(screen.getByRole("button", { name: "By agent" }));
      expect(screen.getByRole("region", { name: "Tasks by agent" })).toBeTruthy();

      await user.click(screen.getByRole("button", { name: "Graph" }));
      const dag = screen.getByRole("region", { name: "Task dependency graph" });
      expect(
        within(dag).getByRole("button", { name: /t2: Throttle integration test/ }),
      ).toBeTruthy();
    } finally {
      client.close();
    }
  });

  it("gates Cancel run behind a danger-solid confirmation dialog", async () => {
    const { user, frames, socket, client } = mountTeam(makeSnapshot("running"));
    try {
      await user.click(screen.getByRole("button", { name: "Cancel run" }));
      const dialog = screen.getByRole("dialog", { name: "Cancel team run?" });
      expect(frames.filter((f) => f.t === "req" && f.method === "teams.cancel")).toHaveLength(0);

      const confirm = within(dialog).getByRole("button", { name: "Cancel run" });
      expect(confirm.className).toContain("btn--danger-solid");
      await user.click(confirm);

      const req = frames.findLast((f) => f.t === "req" && f.method === "teams.cancel");
      expect(req?.t).toBe("req");
      if (req?.t === "req") {
        act(() => socket().receive({ t: "res", id: req.id, ok: true, result: { ok: true } }));
      }
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    } finally {
      client.close();
    }
  });

  it("supports PlanGate inline editing and Ctrl+Enter approval with edited plan", async () => {
    const { user, frames, socket, client } = mountTeam(makeSnapshot("awaiting_plan_approval"));
    try {
      expect(screen.getByText("Plan is ready for your approval.")).toBeTruthy();
      expect(screen.getByText("Task 2 modifies shared stream constants.")).toBeTruthy();

      await user.click(screen.getByRole("button", { name: "Edit plan" }));
      const titleInput = screen.getByLabelText("Title for t1");
      await user.clear(titleInput);
      await user.type(titleInput, "Add server drain guard");
      await user.click(screen.getByRole("button", { name: "Done editing" }));

      fireEvent.keyDown(document.body, { key: "Enter", ctrlKey: true });

      const req = frames.findLast((f) => f.t === "req" && f.method === "teams.approvePlan");
      expect(req?.t).toBe("req");
      if (req?.t === "req") {
        const params = req.params as { runId: string; plan?: TeamPlan };
        expect(params.plan?.tasks[0]?.title).toBe("Add server drain guard");
        act(() => socket().receive({ t: "res", id: req.id, ok: true, result: { ok: true } }));
      }
    } finally {
      client.close();
    }
  });

  it("renders conductor summary in FinalGate and merges on Ctrl+Enter", async () => {
    const { frames, socket, client } = mountTeam(makeSnapshot("awaiting_final_approval"));
    try {
      expect(screen.getByRole("heading", { name: "Combined outcome" })).toBeTruthy();
      expect(screen.getByText("All tasks merged cleanly.")).toBeTruthy();
      expect(screen.getByText("streams.ts")).toBeTruthy();

      fireEvent.keyDown(document.body, { key: "Enter", ctrlKey: true });

      const req = frames.findLast((f) => f.t === "req" && f.method === "teams.finish");
      expect(req?.t).toBe("req");
      if (req?.t === "req") {
        expect(req.params).toEqual({ runId: "run-1", action: "merge" });
        act(() =>
          socket().receive({
            t: "res",
            id: req.id,
            ok: true,
            result: { commit: "deadbeef123456", url: null },
          }),
        );
      }
      await waitFor(() => expect(screen.getByText("deadbeef1234")).toBeTruthy());
    } finally {
      client.close();
    }
  });

  it("enforces TaskDialog preconditions and preserves retry note & dialog on RPC error", async () => {
    const { user, frames, socket, client } = mountTeam(makeSnapshot("running"));
    try {
      const board = screen.getByRole("region", { name: "Tasks by status" });
      await user.click(within(board).getByRole("button", { name: /Add drain guard/ }));
      let dialog = screen.getByRole("dialog", { name: "Add drain guard" });
      expect(
        (within(dialog).getByRole("button", { name: "Assign" }) as HTMLButtonElement).disabled,
      ).toBe(true);
      expect(
        (within(dialog).getByRole("button", { name: "Skip task" }) as HTMLButtonElement).disabled,
      ).toBe(true);
      expect(
        (within(dialog).getByRole("button", { name: "Retry task" }) as HTMLButtonElement).disabled,
      ).toBe(true);
      expect(
        within(dialog).getByRole("link", { name: "Open agent thread" }).getAttribute("href"),
      ).toBe("/t/th-w1");
      await user.click(within(dialog).getByRole("button", { name: "Close" }));

      await user.click(within(board).getByRole("button", { name: /Throttle integration test/ }));
      dialog = screen.getByRole("dialog", { name: "Throttle integration test" });
      const noteBox = within(dialog).getByLabelText(/Note for the agent/i);
      await user.type(noteBox, "Switch to vi.useFakeTimers");
      await user.click(within(dialog).getByRole("button", { name: "Retry task" }));

      const req = frames.findLast((f) => f.t === "req" && f.method === "teams.retryTask");
      expect(req?.t).toBe("req");
      if (req?.t === "req") {
        act(() =>
          socket().receive({
            t: "err",
            id: req.id,
            error: { code: "CONFLICT", message: "Worker busy" },
          }),
        );
      }
      await waitFor(() => expect(screen.getByText("Could not retry the task")).toBeTruthy());
      expect(screen.getByRole("dialog", { name: "Throttle integration test" })).toBeTruthy();
      expect((noteBox as HTMLTextAreaElement).value).toBe("Switch to vi.useFakeTimers");
    } finally {
      client.close();
    }
  });

  it("resumes a failed run from the notice that says why it failed", async () => {
    const snapshot = makeSnapshot("failed");
    snapshot.run.failure = {
      class: "provider_error",
      message: "You've hit your usage limit.",
      retryable: true,
    };
    const { user, frames, client } = mountTeam(snapshot);
    try {
      const notice = screen.getByRole("alert");
      expect(notice.textContent).toContain("You've hit your usage limit.");
      await user.click(within(notice).getByRole("button", { name: "Resume" }));

      const sent = frames.findLast((f) => f.t === "req");
      expect(sent).toMatchObject({ method: "teams.resume", params: { runId: snapshot.run.id } });
    } finally {
      client.close();
    }
  });

  it("offers no Resume while a run with a failure notice waits at the final gate", () => {
    const snapshot = makeSnapshot("awaiting_final_approval");
    snapshot.run.failure = { class: "provider_error", message: "No new plan.", retryable: true };
    const { client } = mountTeam(snapshot);
    try {
      expect(screen.getByRole("alert").textContent).toContain("No new plan.");
      expect(screen.queryByRole("button", { name: "Resume" })).toBeNull();
    } finally {
      client.close();
    }
  });

  it("includes the selected route and effort in the roster even for an offline profile", async () => {
    const snapshot = makeSnapshot();
    snapshot.run.options.conductor = {
      profileId: "opencode",
      model: "opencode-go/muse-ember-1.1-free",
      effort: "max",
    };
    const { user, client } = mountTeam(snapshot);
    try {
      const lead = screen.getByRole("button", { name: /Conductor.*opencode-go.*muse-ember.*max/i });
      expect(lead.getAttribute("title")).toMatch(/muse-ember.*max/i);
      await user.click(lead);
      const roster = screen.getByRole("list", { name: "Run agents" });
      expect(roster.textContent).toMatch(/opencode-go\/muse-ember-1\.1-free.*max/i);
    } finally {
      client.close();
    }
  });

  it("supports expandable roster links, recipient selection, IME guard, and draft preservation in TeamFeed", async () => {
    const { user, frames, socket, client } = mountTeam(makeSnapshot("running"));
    try {
      await user.click(screen.getByRole("button", { name: /Details/ }));
      const rosterList = screen.getByRole("list", { name: "Run agents" });
      const threadLinks = within(rosterList).getAllByRole("link", { name: "Open thread" });
      expect(threadLinks.map((link) => link.getAttribute("href"))).toContain("/t/th-w1");
      expect(threadLinks.map((link) => link.getAttribute("href"))).toContain("/t/th-rev-1");

      const textarea = screen.getByLabelText("Message the team") as HTMLTextAreaElement;
      fireEvent.keyDown(document.body, { key: "m", ctrlKey: true, shiftKey: true });
      expect(document.activeElement).toBe(textarea);

      const recipient = screen.getByLabelText("Recipient");
      await user.selectOptions(recipient, "th-w1");

      await user.type(textarea, "Keep t1 minimal");

      fireEvent.keyDown(textarea, { key: "Enter", isComposing: true });
      expect(frames.filter((f) => f.t === "req" && f.method === "teams.post")).toHaveLength(0);

      await user.click(screen.getByRole("button", { name: "Send" }));
      const req = frames.findLast((f) => f.t === "req" && f.method === "teams.post");
      expect(req?.t).toBe("req");
      if (req?.t === "req") {
        expect(req.params).toEqual({ runId: "run-1", to: "th-w1", text: "Keep t1 minimal" });
        act(() =>
          socket().receive({
            t: "err",
            id: req.id,
            error: { code: "INTERNAL", message: "Disconnected" },
          }),
        );
      }
      await waitFor(() => expect(screen.getByText("Could not post the message")).toBeTruthy());
      expect(textarea.value).toBe("Keep t1 minimal");
    } finally {
      client.close();
    }
  });

  it("renders pipeline badge on board and dialog and marks halted current stage as pending", async () => {
    const base = makeSnapshot("running");
    const pipelineTask: TeamTask = {
      ...base.tasks[1]!,
      id: "task-pipe",
      status: "escalated",
      planned: {
        id: "p1",
        title: "Staged rollout",
        brief: "Run stages sequentially",
        dependsOn: [],
        area: ["apps/server"],
        kind: "implement",
        difficulty: "medium",
        topology: "pipeline",
        stages: [
          {
            id: "draft",
            title: "Draft",
            brief: "Write draft",
            kind: "implement",
            difficulty: "easy",
            acceptance: ["draft"],
          },
          {
            id: "polish",
            title: "Polish",
            brief: "Polish draft",
            kind: "test",
            difficulty: "easy",
            acceptance: ["polish"],
          },
        ],
        acceptance: ["shipped"],
      },
      pipeline: {
        worktreePath: "C:/work/wt-pipe",
        baseRef: "abc123",
        currentStageIndex: 1,
        completedStages: [
          {
            stageId: "draft",
            title: "Draft",
            threadId: "th-draft",
            assignee: { profileId: "claude", model: "opus-5.5" },
            result: {
              summary: "Draft ready",
              filesChanged: ["draft.txt"],
              checks: [],
              openQuestions: [],
            },
            completedAt: "2026-12-06T10:11:00.000Z",
          },
        ],
      },
      escalation: 'Pipeline stage "polish" (2/2) failed',
    };
    const { user, client } = mountTeam({ ...base, tasks: [pipelineTask] });
    try {
      const board = screen.getByRole("region", { name: "Tasks by status" });
      expect(within(board).getByText("pipeline · 2")).toBeTruthy();

      await user.click(within(board).getByRole("button", { name: /Staged rollout/ }));
      const dialog = screen.getByRole("dialog", { name: "Staged rollout" });
      expect(within(dialog).getByText("pipeline · 2 stages")).toBeTruthy();
      expect(within(dialog).queryByText("debate")).toBeNull();
      expect(within(dialog).getByText("Done")).toBeTruthy();
      expect(within(dialog).getByText("Pending")).toBeTruthy();
      expect(within(dialog).queryByText("Running")).toBeNull();
    } finally {
      client.close();
    }
  });
});
