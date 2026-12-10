import {
  dotSpriteForProfile,
  OrchestrationTopologySnapshotSchema,
  TypedHandoffSchema,
  type CompletedHandoff,
  type OrchestrationTopologySnapshot,
  type Preferences,
  type ShellSnapshot,
  type TypedHandoff,
  type WriteBoundary,
} from "@chorus/core";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

function countOf(n: number, noun: string): string {
  return `${n} ${n === 1 ? noun : `${noun}s`}`;
}

interface HandoffBook {
  active: TypedHandoff[];
  recent: CompletedHandoff[];
}

// One book per demo socket, so a handoff keeps its start time and its age grows while you watch.
const books = new WeakMap<ShellSnapshot, HandoffBook>();

type HandoffSeed = Pick<TypedHandoff, "id" | "toRole" | "objective" | "writeBoundary"> &
  Partial<Pick<TypedHandoff, "assignee" | "acceptanceChecks">>;

function handoff(seed: HandoffSeed, createdAt: number): TypedHandoff {
  return TypedHandoffSchema.parse({
    fromLayer: "chief",
    toLayer: "specialist",
    fromRole: "chief",
    createdAt: new Date(createdAt).toISOString(),
    ...seed,
  });
}

function completed(
  seed: HandoffSeed,
  startedAgo: number,
  finishedAgo: number,
  now: number,
  violations: CompletedHandoff["violations"] = [],
): CompletedHandoff {
  return {
    handoff: handoff(seed, now - startedAgo),
    completedAt: new Date(now - finishedAgo).toISOString(),
    violations,
  };
}

const WORKTREE: WriteBoundary = {
  mode: "isolated_worktree",
  allowedPaths: [],
  forbiddenPaths: [".git/"],
};
const READ_ONLY: WriteBoundary = { mode: "read_only", allowedPaths: [], forbiddenPaths: [] };

function createBook(now: number): HandoffBook {
  const claude = { profileId: "claude", model: "opus-5.5" };
  const codex = { profileId: "codex", model: "gpt-6.2-sol" };
  const agy = { profileId: "agy", model: "gemini-4-neon-high" };
  return {
    active: [
      handoff(
        {
          id: "demo-handoff-coder",
          toRole: "coder",
          assignee: claude,
          objective: "Add the drain guard to the websocket pump so a slow client cannot stall it.",
          writeBoundary: WORKTREE,
          acceptanceChecks: ["pnpm run test passes", "No change under packages/core"],
        },
        now - 4 * MINUTE,
      ),
      handoff(
        {
          id: "demo-handoff-verifier",
          toRole: "verifier",
          assignee: codex,
          objective: "Review the drain guard diff against the acceptance checks.",
          writeBoundary: READ_ONLY,
          acceptanceChecks: ["Every check has evidence"],
        },
        now - 40_000,
      ),
    ],
    recent: [
      completed(
        {
          id: "demo-handoff-import",
          toRole: "coder",
          assignee: agy,
          objective: "Normalize import currency codes in the ledger exporter.",
          writeBoundary: {
            mode: "scoped_files",
            allowedPaths: ["apps/server/src/domain/import"],
            forbiddenPaths: [".git/"],
          },
          acceptanceChecks: ["Exporter tests pass"],
        },
        14 * MINUTE,
        6 * MINUTE,
        now,
        [
          { path: "apps/server/src/api/rpcRouter.ts", reason: "outside_scope" },
          { path: ".git/hooks/pre-commit", reason: "forbidden" },
        ],
      ),
      completed(
        {
          id: "demo-handoff-totals",
          toRole: "verifier",
          assignee: claude,
          objective: "Check the quarterly ledger totals against the source CSV.",
          writeBoundary: READ_ONLY,
          acceptanceChecks: ["Totals match to the cent"],
        },
        32 * MINUTE,
        23 * MINUTE,
        now,
      ),
      completed(
        {
          id: "demo-handoff-replay",
          toRole: "coder",
          assignee: codex,
          objective: "Replay harness for the Codex fixtures.",
          writeBoundary: WORKTREE,
          acceptanceChecks: ["Fixtures replay without a network call"],
        },
        90 * MINUTE,
        64 * MINUTE,
        now,
      ),
      completed(
        {
          id: "demo-handoff-plan",
          toRole: "thinker",
          assignee: claude,
          objective: "Break the device pairing flow into tasks with acceptance checks.",
          writeBoundary: READ_ONLY,
        },
        2.5 * HOUR,
        2 * HOUR,
        now,
      ),
      completed(
        {
          id: "demo-handoff-tokens",
          toRole: "coder",
          assignee: claude,
          objective: "Device tokens for the pairing flow.",
          writeBoundary: WORKTREE,
          acceptanceChecks: ["Token tests pass"],
        },
        4 * HOUR,
        3 * HOUR,
        now,
      ),
      completed(
        {
          id: "demo-handoff-review",
          toRole: "verifier",
          assignee: codex,
          objective: "Review the visitor guide edits.",
          writeBoundary: READ_ONLY,
        },
        6 * HOUR,
        5 * HOUR,
        now,
        [{ path: "docs/visitor-notes.md", reason: "read_only" }],
      ),
    ],
  };
}

function topology(shell: ShellSnapshot, book: HandoffBook): OrchestrationTopologySnapshot {
  const runningRuns = shell.teamRuns.filter((run) => run.status === "running").length;
  const runningThreads = shell.threads.filter(
    (thread) => thread.status === "running" || thread.status === "starting",
  ).length;
  const worktrees = shell.threads.filter((thread) => thread.worktree !== null).length;
  const specialistHandoffs = book.active.length;
  const fromShell = shell.providers.map((entry) => ({
    profileId: entry.profile.id,
    label: entry.profile.label,
    kind: entry.profile.kind,
    sprite: dotSpriteForProfile(entry.profile).sprite,
    connected: entry.profile.enabled,
    readOnlyCapable: entry.capabilities.permissionModes.includes("plan"),
  }));
  // The demo shell may already carry these tools (the model picker's demo adds OpenCode).
  const known = new Set(fromShell.map((connector) => connector.profileId));
  const extras = [
    {
      profileId: "opencode",
      label: "OpenCode",
      kind: "acp",
      sprite: "opencode",
      connected: true,
      readOnlyCapable: false,
    },
    {
      profileId: "qwen",
      label: "Qwen Code",
      kind: "acp",
      sprite: "qwen",
      connected: false,
      readOnlyCapable: false,
    },
  ].filter((connector) => !known.has(connector.profileId));
  const connectors = [...fromShell, ...extras];
  const connected = connectors.filter((connector) => connector.connected).length;
  return OrchestrationTopologySnapshotSchema.parse({
    enabled: true,
    layers: [
      {
        layer: "chief",
        label: "Chief of Staff",
        healthy: true,
        activeCount: runningRuns + specialistHandoffs,
        detail: `${countOf(runningRuns, "team run")}, 0 workflows, ${countOf(specialistHandoffs, "handoff")}`,
      },
      {
        layer: "specialist",
        label: "Specialists",
        healthy: true,
        activeCount: specialistHandoffs,
        detail: `${countOf(specialistHandoffs, "active task")}, ${countOf(specialistHandoffs, "handoff")}`,
      },
      {
        layer: "runtime",
        label: "Execution Runtime",
        healthy: true,
        activeCount: runningThreads,
        detail: `${countOf(runningThreads, "running thread")}, ${countOf(worktrees, "worktree")}`,
      },
      {
        layer: "connector",
        label: "CLI / TUI Connectors",
        healthy: connected > 0,
        activeCount: connected,
        detail: `${connected} of ${countOf(connectors.length, "connector")} ready`,
      },
    ],
    activeHandoffs: book.active,
    recentHandoffs: book.recent,
    connectedConnectors: connectors,
  });
}

/**
 * `orchestration.topology` for demo mode. It follows `preferences.grokBotEnabled` the way the
 * server does: off answers `enabled: false` with every list empty.
 */
export function demoLayersCall(
  method: string,
  shell: ShellSnapshot,
  preferences: Preferences,
): OrchestrationTopologySnapshot | undefined {
  if (method !== "orchestration.topology") return undefined;
  if (!preferences.grokBotEnabled) {
    return {
      enabled: false,
      layers: [],
      activeHandoffs: [],
      recentHandoffs: [],
      connectedConnectors: [],
    };
  }
  let book = books.get(shell);
  if (book === undefined) {
    book = createBook(Date.now());
    books.set(shell, book);
  }
  return topology(shell, book);
}
