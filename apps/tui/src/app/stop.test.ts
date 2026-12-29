import type { Thread, ThreadSnapshot } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { openWorkbench, threadNamed, threadSnapshot } from "./workbench.fixtures.js";

type Run = ThreadSnapshot["runs"][number];

function run(status: Run["status"]): Run {
  return {
    id: "r1",
    threadId: "t1",
    ordinal: 1,
    status,
    input: { text: "Go", attachments: [] },
    model: { model: "opus-5" },
    mode: "ask",
    checkpointRef: null,
    failure: null,
    tokens: null,
    queuedAt: "2026-12-01T10:00:00.000Z",
    startedAt: "2026-12-01T10:00:00.000Z",
    endedAt: null,
  };
}

function snapshotOf(thread: Partial<Thread>, change: Partial<ThreadSnapshot> = {}): ThreadSnapshot {
  return threadSnapshot("t1", { thread: threadNamed("t1", thread), ...change });
}

/** With this thread open. */
async function open(snapshot: ThreadSnapshot) {
  const app = await openWorkbench({ thread: () => snapshot });
  await app.workbench.actions.openThread("t1");
  return app;
}

describe("agents that go on in an idle chat", () => {
  it.each([
    [1, "1 agent is still at work. Ctrl+S stops it.", "Stopped the agent that was at work."],
    [3, "3 agents are still at work. Ctrl+S stops them.", "Stopped the 3 agents at work."],
  ])("are named below the prompt and stopped with Ctrl+S (%i)", async (count, hint, done) => {
    const app = await open(snapshotOf({ agentsAtWork: count }));
    expect(app.screen()).toContain(hint);
    await app.press("s", { ctrl: true });
    expect(app.sent("threads.interrupt")).toEqual([{ threadId: "t1", runId: undefined }]);
    expect(app.toastText()).toBe(done);
  });

  it("go on when Esc clears the prompt", async () => {
    const app = await open(snapshotOf({ agentsAtWork: 2 }));
    await app.type("never mind");
    await app.press("escape");
    await app.press("escape");
    expect(app.workbench.state().draft.text).toBe("");
    expect(app.sent("threads.interrupt")).toEqual([]);
  });

  it("are not named any more once they are done", async () => {
    const app = await open(snapshotOf({ agentsAtWork: 1 }));
    app.event("thread", {
      type: "thread.upserted",
      thread: threadNamed("t1", { agentsAtWork: 0 }),
    });
    expect(app.screen()).not.toContain("at work");
    await app.press("s", { ctrl: true });
    expect(app.sent("threads.interrupt")).toEqual([]);
  });

  /** A thread of a server that does not count agents, with a card for each of these. */
  function withCards(...statuses: string[]): ThreadSnapshot {
    const cards = statuses.map((status, index) => ({
      runId: "r1",
      item: { id: `a${index}`, type: "subagent", status, name: "x", description: "y" },
    }));
    return snapshotOf({}, { items: cards as unknown as ThreadSnapshot["items"] });
  }

  it("are known by their running cards when the server does not count them", async () => {
    const app = await open(withCards("completed", "running", "failed"));
    expect(app.screen()).toContain("1 agent is still at work.");
  });

  it("are not named when all their cards have ended", async () => {
    const app = await open(withCards("completed", "failed"));
    expect(app.screen()).not.toContain("at work");
    await app.press("s", { ctrl: true });
    expect(app.sent("threads.interrupt")).toEqual([]);
  });

  it("are what Stop ends when one of them asks and no turn runs", async () => {
    const app = await open(
      snapshotOf({ status: "waiting", agentsAtWork: 1 }, { runs: [run("completed")] }),
    );
    await app.press("s", { ctrl: true });
    expect(app.toastText()).toBe("Stopped the agent that was at work.");
  });
});

describe("agents beside a running turn", () => {
  it("leave Stop to the turn", async () => {
    const app = await open(
      snapshotOf({ status: "running", agentsAtWork: 2 }, { runs: [run("running")] }),
    );
    expect(app.screen()).not.toContain("still at work");
    await app.press("s", { ctrl: true });
    expect(app.sent("threads.interrupt")).toEqual([{ threadId: "t1", runId: "r1" }]);
    expect(app.toastText()).toBe("Stopped the running turn.");
  });
});
