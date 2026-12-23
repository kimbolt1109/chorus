import type { Preferences, TeamSnapshot, Thread, ThreadSnapshot, Topic } from "@chorus/core";
import { AppError, DEFAULT_PREFERENCES } from "@chorus/core";

import { createMemoryTransport } from "@/lib/rpc/memoryTransport";

import { demoBackendCall } from "./demoBackends";
import { demoCouncilCall, demoCouncilPreferences } from "./demoCouncil";
import { createDemoData } from "./demoData";
import { demoFoldersCall } from "./demoFolders";
import { demoLayersCall } from "./demoLayers";
import { demoModelPreferences, withDemoOpenCode } from "./demoModels";
import { demoPlaybookCall } from "./demoPlaybook";
import { demoThreadSnapshot } from "./demoThread";
import { demoTimersCall } from "./demoTimers";
import { demoTodayCall } from "./demoToday";
import { demoUsageHistory, demoUsageRange, demoUsageSummary } from "./demoUsage";

export function createDemoSocket() {
  const { shell: baseShell, teams } = createDemoData();
  const shell = withDemoOpenCode(baseShell);
  const at = (offset: number) => new Date(Date.now() + offset).toISOString();
  let preferences: Preferences = {
    ...DEFAULT_PREFERENCES,
    ...demoCouncilPreferences(),
    ...demoModelPreferences(),
  };
  let terminalCounter = 0;
  let commitCounter = 1;
  const threads = new Map<string, ThreadSnapshot>();
  for (const thread of shell.threads) {
    if (thread.id === "backpressure") {
      threads.set(thread.id, demoThreadSnapshot(thread, at));
    } else {
      threads.set(thread.id, {
        thread,
        runs: [],
        items: [],
        requests: [],
        hasOlder: false,
      });
    }
  }

  function snapshot(topic: Topic) {
    if (topic.kind === "shell") return shell;
    if (topic.kind === "team") return teams.find(({ run }) => run.id === topic.runId);
    if (topic.kind === "thread") return threads.get(topic.threadId);
    return undefined;
  }

  return createMemoryTransport((frame, socket) => {
    queueMicrotask(() => {
      switch (frame.t) {
        case "req": {
          let result: unknown;
          try {
            result = demoCall(frame.method, frame.params, {
              shell,
              threads,
              teams,
              getPreferences: () => preferences,
              setPreferences: (next) => {
                preferences = next;
              },
              nextTerminalId: () => `demo-term-${++terminalCounter}`,
              nextCommitHash: () => `7a4c9f${String(commitCounter++).padStart(2, "0")}`,
            });
          } catch (error) {
            // A demo answer can refuse the way the server does, such as a folder that is not there.
            if (!(error instanceof AppError)) throw error;
            socket.receive({
              t: "err",
              id: frame.id,
              error: { code: error.code, message: error.message },
            });
            break;
          }
          if (result === undefined) {
            socket.receive({
              t: "err",
              id: frame.id,
              error: { code: "validation", message: "Demo mode cannot run RPC calls." },
            });
            break;
          }
          socket.receive({ t: "res", id: frame.id, ok: true, result });
          break;
        }
        case "sub": {
          if (frame.topic.kind === "output") {
            socket.receive({
              t: "out",
              sub: frame.id,
              mode: "replace",
              text:
                "RUN  v3.2.7 C:/work/chorus/apps/server\n" +
                " ✓ src/api/wsSession.test.ts (2 of 3) 41ms\n" +
                " > verifies drain timeout closes with 1013...\n",
            });
            break;
          }
          if (frame.topic.kind === "terminal") {
            socket.receive({
              t: "out",
              sub: frame.id,
              mode: "replace",
              text: "Uriel demo shell (read-only)\r\nC:\\work\\chorus> ",
            });
            break;
          }
          const data = snapshot(frame.topic);
          if (data === undefined) {
            socket.receive({ t: "subend", sub: frame.id, reason: "removed" });
            break;
          }
          const seq = 1;
          if (frame.afterSeq !== seq) socket.receive({ t: "snap", sub: frame.id, seq, data });
          socket.receive({ t: "sync", sub: frame.id, seq });
          break;
        }
        case "ping":
          socket.receive({ t: "pong" });
          break;
        case "unsub":
          break;
      }
    });
  });
}

const DEMO_ENTRIES: readonly { path: string; kind: "file" | "dir" }[] = [
  { path: "apps/server/src/api", kind: "dir" },
  { path: "apps/server/src/api/wsSession.ts", kind: "file" },
  { path: "apps/server/src/api/wsSession.test.ts", kind: "file" },
  { path: "apps/server/src/domain/streams/streamHub.ts", kind: "file" },
  { path: "apps/server/src/infrastructure/process/cliProcess.ts", kind: "file" },
  { path: "packages/core/src/sync/streams.ts", kind: "file" },
  { path: "packages/core/src/protocol/rpc.ts", kind: "file" },
  { path: "docs/adr/009-team-bridge-over-http-mcp.md", kind: "file" },
  { path: "package.json", kind: "file" },
];

interface DemoState {
  shell: ReturnType<typeof createDemoData>["shell"];
  threads: Map<string, ThreadSnapshot>;
  teams: TeamSnapshot[];
  getPreferences(): Preferences;
  setPreferences(next: Preferences): void;
  nextTerminalId(): string;
  nextCommitHash(): string;
}

/** Interactive demo answers for workspace UI features; creation RPCs remain blocked. */
function demoCall(method: string, params: unknown, state: DemoState): unknown | undefined {
  const args =
    typeof params === "object" && params !== null ? (params as Record<string, unknown>) : {};
  switch (method) {
    case "preferences.get":
      return state.getPreferences();
    case "preferences.update": {
      const patch =
        typeof args.patch === "object" && args.patch !== null
          ? (args.patch as Partial<Preferences>)
          : {};
      const next = { ...state.getPreferences(), ...patch };
      state.setPreferences(next);
      return next;
    }
    case "devices.list":
      return [];
    case "git.status":
      return {
        isRepo: true,
        branch: "chorus/ws-backpressure",
        upstream: "origin/chorus/ws-backpressure",
        ahead: 1,
        behind: 0,
        files: [
          { path: "apps/server/src/api/wsSession.ts", status: "modified", staged: false },
          { path: "apps/server/src/api/wsSession.test.ts", status: "added", staged: false },
        ],
        canOpenPullRequest: true,
      };
    case "git.diff":
      return shareBackpressurePatch();
    case "git.commit": {
      const raw =
        typeof args.message === "string" && args.message.trim() !== ""
          ? args.message.trim()
          : "feat(server): add backpressure drain guard on ws pump";
      return { commit: state.nextCommitHash(), message: raw };
    }
    case "git.push":
      return { ok: true };
    case "git.openPullRequest":
      return { url: "https://github.com/chorus-demo/chorus/pull/42" };
    case "threads.revert":
      return { ok: true };
    case "threads.interrupt":
      return { ok: true };
    case "threads.update": {
      const threadId = String(args.threadId ?? "");
      const existing = state.shell.threads.find((thread) => thread.id === threadId);
      if (!existing) return undefined;
      const patch =
        typeof args.patch === "object" && args.patch !== null
          ? (args.patch as Partial<Thread>)
          : {};
      const updated: Thread = { ...existing, ...patch, updatedAt: new Date().toISOString() };
      return updated;
    }
    case "threads.fork": {
      const threadId = String(args.threadId ?? "");
      const existing = state.shell.threads.find((thread) => thread.id === threadId);
      if (!existing) return undefined;
      const id = `${existing.id}-fork`;
      const title =
        typeof args.title === "string" && args.title.trim() !== ""
          ? args.title.trim()
          : `${existing.title} (fork)`;
      const forked: Thread = {
        ...existing,
        id,
        title,
        status: "idle",
        parent: { threadId: existing.id, kind: "fork" },
        updatedAt: new Date().toISOString(),
      };
      state.threads.set(id, {
        thread: forked,
        runs: [],
        items: [],
        requests: [],
        hasOlder: false,
      });
      return forked;
    }
    case "files.search": {
      const query = String(args.query ?? "").toLowerCase();
      return DEMO_ENTRIES.filter((entry) => entry.path.toLowerCase().includes(query));
    }
    case "files.read": {
      const path = String(args.path ?? "");
      return {
        text: `// ${path}\nexport function waitForDrain(socket: WebSocket, lowWater: number) {\n  return socket.bufferedAmount <= lowWater;\n}\n`,
        truncated: false,
        binary: false,
      };
    }
    case "terminals.open":
      return { terminalId: state.nextTerminalId() };
    case "terminals.input":
    case "terminals.resize":
    case "terminals.close":
      return { ok: true };
    case "usage.history": {
      const range = args.range;
      return demoUsageHistory(range === "24h" || range === "30d" || range === "90d" ? range : "7d");
    }
    case "usage.summary":
      return demoUsageSummary(demoUsageRange(args.range));
    case "usage.rescan":
      return { running: false, lastFinishedAt: new Date().toISOString() };
    case "maintenance.diagnostics":
      return {
        uptimeSeconds: 0,
        memoryRssBytes: 0,
        memoryHeapUsedBytes: 0,
        dbSizeBytes: 0,
        dbReclaimableBytes: 0,
        eventCount: 0,
        usageRecordCount: 0,
        activeChildren: [],
        recentLogs: [],
      };
    case "maintenance.reclaim":
      return {
        dryRun: args.dryRun === true,
        prunedEvents: 0,
        prunedUsageRecords: 0,
        beforeBytes: 0,
        afterBytes: 0,
        reclaimedBytes: 0,
      };
    case "maintenance.stopChild":
      return { ok: true };
    default:
      return (
        demoCouncilCall(method, args, state.shell) ??
        demoBackendCall(method, args) ??
        demoTimersCall(method, args, state.shell) ??
        demoLayersCall(method, state.shell, state.getPreferences()) ??
        demoPlaybookCall(method, args, state.shell, state.getPreferences()) ??
        demoFoldersCall(method, args, state.shell) ??
        demoTodayCall(method, args, state)
      );
  }
}

interface DemoDiffFile {
  path: string;
  kind: "add" | "modify" | "delete" | "rename";
  additions: number;
  deletions: number;
  binary: boolean;
  truncated: boolean;
  patch: string;
}

/** The backpressure change from the demo thread, as a schema-valid diff. */
function shareBackpressurePatch(): { baseRef: string | null; files: DemoDiffFile[] } {
  const session = [
    "--- a/apps/server/src/api/wsSession.ts",
    "+++ b/apps/server/src/api/wsSession.ts",
    "@@ -18,6 +18,9 @@",
    " const REPLAY_MAX_BYTES = 1_048_576;",
    "+const HIGH_WATER = 1_048_576;",
    "+const LOW_WATER = 262_144;",
    "+const DRAIN_TIMEOUT_MS = 15_000;",
    " ",
    " export function attachWsSession(socket, deps) {",
    "@@ -61,7 +64,11 @@",
    "   for (const event of replay) {",
    "-    socket.send(encode(event));",
    "+    if (socket.bufferedAmount > HIGH_WATER) {",
    "+      await waitForDrain(socket, LOW_WATER, DRAIN_TIMEOUT_MS);",
    "+    }",
    "+    socket.send(encode(event));",
    "     cursor = event.seq;",
    "   }",
  ].join("\n");
  const test = [
    "--- /dev/null",
    "+++ b/apps/server/src/api/wsSession.test.ts",
    "@@ -0,0 +1,6 @@",
    '+  it("pauses while the buffer is full and resumes from the same seq", async () => {',
    "+    const socket = fakeSocket({ bufferAbove: HIGH_WATER });",
    "+    await pump(subscription, socket);",
    "+    expect(socket.sent.map((event) => event.seq)).toEqual([1, 2, 3]);",
    "+  });",
    " });",
  ].join("\n");

  return {
    baseRef: "main",
    files: [
      diffFile("apps/server/src/api/wsSession.ts", "modify", session),
      diffFile("apps/server/src/api/wsSession.test.ts", "add", test),
    ],
  };
}

function diffFile(path: string, kind: DemoDiffFile["kind"], patch: string): DemoDiffFile {
  let additions = 0;
  let deletions = 0;
  for (const line of patch.split("\n")) {
    if (line.startsWith("+") && !line.startsWith("+++")) additions += 1;
    else if (line.startsWith("-") && !line.startsWith("---")) deletions += 1;
  }
  return { path, kind, additions, deletions, binary: false, truncated: false, patch };
}
