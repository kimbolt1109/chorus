import type { ThreadSnapshot, Topic } from "@chorus/core";
import { DEFAULT_PREFERENCES } from "@chorus/core";

import { createMemoryTransport } from "@/lib/rpc/memoryTransport";

import { createDemoData } from "./demoData";
import { demoThreadSnapshot } from "./demoThread";

export function createDemoSocket() {
  const { shell, teams } = createDemoData();
  const at = (offset: number) => new Date(Date.now() + offset).toISOString();
  const threads = new Map<string, ThreadSnapshot>();
  for (const thread of shell.threads) {
    // Only the backpressure thread has a written transcript; others open empty.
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
          const result = demoCall(frame.method, frame.params);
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

const DEMO_FILES = [
  "apps/server/src/api/wsSession.ts",
  "apps/server/src/api/wsSession.test.ts",
  "apps/server/src/domain/streams/streamHub.ts",
  "apps/server/src/infrastructure/process/cliProcess.ts",
  "packages/core/src/sync/streams.ts",
  "packages/core/src/protocol/rpc.ts",
  "docs/adr/009-team-bridge-over-http-mcp.md",
  "package.json",
];

/** Read-only answers the demo UI needs; every action that would run work is refused. */
function demoCall(method: string, params: unknown): unknown | undefined {
  const args = typeof params === "object" && params !== null ? params : {};
  switch (method) {
    case "preferences.get":
      return DEFAULT_PREFERENCES;
    case "devices.list":
      return [];
    case "git.diff":
      return shareBackpressurePatch();
    case "files.search": {
      const query = String((args as { query?: unknown }).query ?? "").toLowerCase();
      return DEMO_FILES.filter((path) => path.toLowerCase().includes(query)).map((path) => ({
        path,
        kind: "file",
      }));
    }
    case "files.read": {
      const path = String((args as { path?: unknown }).path ?? "");
      return {
        text: "// " + path + "\n// Demo mode shows a placeholder here.\nexport const ok = true;\n",
        truncated: false,
        binary: false,
      };
    }
    default:
      return undefined;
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
    "--- a/apps/server/src/api/wsSession.test.ts",
    "+++ b/apps/server/src/api/wsSession.test.ts",
    "@@ -40,3 +40,9 @@",
    "   });",
    "+",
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
      diffFile("apps/server/src/api/wsSession.ts", session),
      diffFile("apps/server/src/api/wsSession.test.ts", test),
    ],
  };
}

function diffFile(path: string, patch: string): DemoDiffFile {
  let additions = 0;
  let deletions = 0;
  for (const line of patch.split("\n")) {
    if (line.startsWith("+") && !line.startsWith("+++")) additions += 1;
    else if (line.startsWith("-") && !line.startsWith("---")) deletions += 1;
  }
  return { path, kind: "modify", additions, deletions, binary: false, truncated: false, patch };
}
