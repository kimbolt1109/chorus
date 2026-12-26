import type { Run, Thread } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { aRun, aThread } from "@tests/support/entities.js";

import { pastConversation } from "./pastConversation.js";
import { forkOf } from "./threadFork.js";

const NOW = "2026-12-26T10:00:00.000Z";

function storeWith(threads: Thread[], runs: Run[]) {
  return {
    getThread: (id: string) => threads.find((thread) => thread.id === id) ?? null,
    listRuns: (threadId: string, page: { beforeOrdinal?: number; limit: number }) =>
      runs
        .filter((run) => run.threadId === threadId && run.ordinal < (page.beforeOrdinal ?? 1e9))
        .sort((a, b) => b.ordinal - a.ordinal)
        .slice(0, page.limit),
  };
}

const run = (threadId: string, ordinal: number, extra: Partial<Run> = {}): Run =>
  aRun({ id: `${threadId}-${ordinal}`, threadId, ordinal, ...extra });

const child = { id: "child", title: undefined, scratchDir: null, now: NOW };

describe("the turns a session did not take part in", () => {
  it("holds the parent's running turn, and not the ones still waiting in its queue", () => {
    const parent = aThread({ id: "parent" });
    const store = storeWith(
      [parent],
      [
        run("parent", 1),
        run("parent", 2, { status: "running", endedAt: null }),
        run("parent", 3, { status: "queued", startedAt: null, endedAt: null }),
      ],
    );
    const fork = forkOf(store, parent, child);

    expect(fork.parent).toEqual({ threadId: "parent", kind: "fork", throughOrdinal: 2 });
    const past = pastConversation(store, fork, 1);
    expect(past.inherited.map(({ id }) => id)).toEqual(["parent-1", "parent-2"]);
    expect(past).toMatchObject({ own: [], inheritedElsewhere: false, parentMissing: false });
  });

  it("holds nothing of a parent that had not begun when it was forked", () => {
    const parent = aThread({ id: "parent" });
    const fork = forkOf(storeWith([parent], []), parent, child);

    const past = pastConversation(storeWith([parent], [run("parent", 1)]), fork, 1);

    expect(past.inherited).toEqual([]);
  });

  it("keeps the nearest parent's turns when an older thread of the chain is gone", () => {
    const middle = aThread({ id: "middle", parent: { threadId: "gone", kind: "fork" } });
    const store = storeWith([middle], [run("middle", 1)]);
    const past = pastConversation(store, forkOf(store, middle, child), 1);

    expect(past.inherited.map(({ id }) => id)).toEqual(["middle-1"]);
    expect(past.parentMissing).toBe(true);
  });

  it("ends when stored threads name each other as parent", () => {
    const a = aThread({ id: "a", parent: { threadId: "b", kind: "fork" } });
    const b = aThread({ id: "b", parent: { threadId: "a", kind: "fork" } });

    const past = pastConversation(storeWith([a, b], [run("a", 1), run("b", 1)]), a, 2);

    expect(past.inherited.map(({ id }) => id)).toEqual(["b-1"]);
    expect(past.own.map(({ id }) => id)).toEqual(["a-1"]);
  });

  it("does not hand a team thread the turns of the thread that started the team", () => {
    const lead = aThread({ id: "lead" });
    const worker = aThread({ id: "worker", parent: { threadId: "lead", kind: "team" } });

    const past = pastConversation(storeWith([lead, worker], [run("lead", 1)]), worker, 1);

    expect(past).toMatchObject({ inherited: [], parentMissing: false });
  });
});
