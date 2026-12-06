import type { ThreadSnapshot, Topic } from "@chorus/core";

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
        case "req":
          socket.receive({
            t: "err",
            id: frame.id,
            error: { code: "validation", message: "Demo mode cannot run RPC calls." },
          });
          break;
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
