import type {
  ProviderEntry,
  ShellSnapshot,
  TeamMessage,
  TeamPlan,
  TeamRun,
  TeamSnapshot,
  TeamTask,
} from "@chorus/core";
import { act, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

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

export function makeSnapshot(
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

export function mountTeam(snapshot: TeamSnapshot) {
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
