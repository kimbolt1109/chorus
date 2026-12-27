import type { Project, ProviderEntry, ShellSnapshot, Thread } from "@chorus/core";

import { demoTeams } from "./demoTeams";

const HOUR = 3_600_000;
const MINUTE = 60_000;

export function createDemoData(now = Date.now()) {
  const at = (offset: number) => new Date(now + offset).toISOString();
  const createdAt = at(-14 * 24 * HOUR);
  const providerRows = [
    ["claude", "Claude", "opus-5.5", "5h window", 62, 1.8 * HOUR],
    ["codex", "Codex", "gpt-6.2-sol", "Weekly", 31, 32 * HOUR],
    ["agy", "Antigravity", "gemini-4-neon-high", "Gemini pool", 84, 3.2 * HOUR],
  ] as const;
  const providers: ProviderEntry[] = providerRows.map(
    ([id, label, model, windowLabel, usedPercent, reset]) => ({
      profile: {
        id,
        label,
        kind: id === "agy" ? "acp" : id,
        ...(id === "agy" ? { flavor: "agy" } : {}),
        binaryPath: null,
        enabled: true,
        lean: false,
        maxConcurrentSessions: 2,
      },
      capabilities: {
        permissionModes: ["plan", "ask", "edits", "full"],
        supportsInterrupt: true,
        supportsResume: true,
        supportsFork: true,
        supportsSteer: id === "codex",
        supportsModelSwitch: true,
        supportsModeSwitch: true,
        supportsApprovals: true,
        supportsQuestions: true,
        supportsSystemPromptAppend: true,
        supportsMcpInjection: true,
        supportsImages: true,
        lightThreads:
          id === "claude" ? "keepsProject" : id === "codex" ? "leavesProjectOut" : undefined,
        streamsCommandOutput: true,
        hasBackgroundWork: id === "claude",
        reportsQuota: true,
      },
      status: {
        profileId: id,
        installed: true,
        version: id === "claude" ? "2.1.337" : id === "codex" ? "0.173.0" : "1.5.24",
        signedIn: "yes",
        binaryPath: null,
        models: [
          {
            id: model,
            label: model,
            efforts: id === "agy" ? [] : ["low", "medium", "high", "max"],
            defaultEffort: id === "agy" ? undefined : "high",
            quotaPool: id === "agy" ? "gemini" : null,
            contextWindow: 200_000,
          },
        ],
        warnings: [],
        checkedAt: at(-14_000),
      },
      quota: {
        profileId: id,
        windows: [
          {
            id: "quota",
            label: windowLabel,
            usedPercent,
            resetsAt: at(reset),
            pool: id === "agy" ? "gemini" : null,
          },
        ],
        readAt: at(-14_000),
        source: "cli-call",
      },
    }),
  );

  const projects: Project[] = ["chorus", "ledgerline", "harbor-site"].map((id) => ({
    id,
    name: id,
    path: "C:/work/" + id,
    checkCommand: "pnpm run test",
    defaultModel: { profileId: "claude", model: "opus-5.5" },
    defaultMode: "ask",
    createdAt,
    updatedAt: at(-2 * MINUTE),
  }));

  const threads = [
    [
      "backpressure",
      "chorus",
      "Backpressure on the thread event stream",
      "claude",
      "running",
      -2 * MINUTE,
    ],
    [
      "replay-harness",
      "chorus",
      "Replay harness for Codex fixtures",
      "codex",
      "waiting",
      -6 * MINUTE,
    ],
    ["device-tokens", "chorus", "Device tokens for the pairing flow", "agy", "idle", -2 * HOUR],
    ["checkpoint-ref", "chorus", "Flaky checkpoint ref test", "claude", "idle", -24 * HOUR],
    [
      "ledger-exports",
      "ledgerline",
      "Verify the reconciled exports",
      "codex",
      "running",
      -4 * MINUTE,
    ],
    [
      "ledger-totals",
      "ledgerline",
      "Review quarterly ledger totals",
      "agy",
      "waiting",
      -35 * MINUTE,
    ],
    ["ledger-import", "ledgerline", "Normalize import currency codes", "claude", "idle", -5 * HOUR],
    ["harbor-layout", "harbor-site", "Tune the harbor map layout", "agy", "running", -3 * MINUTE],
    [
      "harbor-guides",
      "harbor-site",
      "Review the visitor guide edits",
      "claude",
      "waiting",
      -13 * MINUTE,
    ],
    ["harbor-icons", "harbor-site", "Audit the marina icon set", "codex", "idle", -26 * HOUR],
  ] as const;

  const threadRows = threads.map(([id, projectId, title, profileId, status, offset]): Thread => ({
    id,
    projectId,
    title,
    profileId,
    model: {
      model:
        providers.find((entry) => entry.profile.id === profileId)?.status?.models[0]?.id ??
        "opus-5.5",
    },
    mode: "ask",
    status,
    worktree:
      id === "backpressure"
        ? {
            path: "C:/work/chorus/.worktrees/ws-backpressure",
            branch: "chorus/ws-backpressure",
            baseRef: "main",
          }
        : null,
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
    tokens:
      id === "backpressure"
        ? {
            inputTokens: 31_200,
            outputTokens: 4_110,
            contextTokens: 42_000,
            contextWindow: 200_000,
          }
        : null,
    lastError: null,
    lastRunId: null,
    createdAt,
    updatedAt: at(offset),
  }));
  const teams = demoTeams(at);
  const shell: ShellSnapshot = {
    projects,
    threads: threadRows,
    teamRuns: teams.map(({ run }) => run),
    providers,
  };
  return { shell, teams };
}
