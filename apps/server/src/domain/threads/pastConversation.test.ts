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
    const past = pastConversation(store, fork, "now");
    expect(past.inherited.map(({ id }) => id)).toEqual(["parent-1", "parent-2"]);
    expect(past).toMatchObject({ own: [], inheritedElsewhere: false, parentMissing: false });
  });

  it("holds nothing of a parent that had not begun when it was forked", () => {
    const parent = aThread({ id: "parent" });
    const fork = forkOf(storeWith([parent], []), parent, child);

    const past = pastConversation(storeWith([parent], [run("parent", 1)]), fork, "now");

    expect(past.inherited).toEqual([]);
  });

  it("keeps the nearest parent's turns when an older thread of the chain is gone", () => {
    const middle = aThread({ id: "middle", parent: { threadId: "gone", kind: "fork" } });
    const store = storeWith([middle], [run("middle", 1)]);
    const past = pastConversation(store, forkOf(store, middle, child), "now");

    expect(past.inherited.map(({ id }) => id)).toEqual(["middle-1"]);
    expect(past.parentMissing).toBe(true);
  });

  it("knows which of the parent's turns had their files put back", () => {
    const parent = aThread({ id: "parent", fileRestores: [{ toOrdinal: 2, afterOrdinal: 3 }] });
    const store = storeWith(
      [parent],
      [1, 2, 3, 4].map((ordinal) => run("parent", ordinal)),
    );
    const past = pastConversation(store, forkOf(store, parent, child), "now");

    expect([...past.undone]).toEqual(["parent-2", "parent-3"]);
  });

  it("ends when stored threads name each other as parent", () => {
    const a = aThread({ id: "a", parent: { threadId: "b", kind: "fork" } });
    const b = aThread({ id: "b", parent: { threadId: "a", kind: "fork" } });

    const past = pastConversation(storeWith([a, b], [run("a", 1), run("b", 1)]), a, "now");

    expect(past.inherited.map(({ id }) => id)).toEqual(["b-1"]);
    expect(past.own.map(({ id }) => id)).toEqual(["a-1"]);
  });

  it("does not hand a team thread the turns of the thread that started the team", () => {
    const lead = aThread({ id: "lead" });
    const worker = aThread({ id: "worker", parent: { threadId: "lead", kind: "team" } });

    const past = pastConversation(storeWith([lead, worker], [run("lead", 1)]), worker, "now");

    expect(past).toMatchObject({ inherited: [], parentMissing: false });
  });

  describe("when a message went ahead of one that waited in the queue", () => {
    const at = (minute: number) => `2026-12-26T09:0${minute}:00.000Z`;
    const build = run("t", 1, { startedAt: at(1) });
    const waited = run("t", 2, { startedAt: at(3) });
    const stop = run("t", 3, { startedAt: at(2) });

    it("tells the one that waited about it", () => {
      const thread = aThread({ id: "t" });
      const running = { ...waited, status: "running" as const, endedAt: null };
      const store = storeWith([thread], [build, running, stop]);

      expect(pastConversation(store, thread, waited.id).own).toEqual([build, stop]);
    });

    it("has them in the order they ran, and knows what a restore undid of them", () => {
      const thread = aThread({ id: "t", fileRestores: [{ toOrdinal: 2, afterOrdinal: 3 }] });
      const past = pastConversation(storeWith([thread], [build, waited, stop]), thread, "now");

      expect(past.own).toEqual([build, stop, waited]);
      expect([...past.undone]).toEqual([waited.id]);
    });

    it("leaves out of a fork the one that still waited when the fork was made", () => {
      const parent = aThread({ id: "t" });
      const queued = { ...waited, status: "queued" as const, startedAt: null, endedAt: null };
      const fork = forkOf(storeWith([parent], [build, queued, stop]), parent, {
        ...child,
        now: "2026-12-26T09:02:30.000Z",
      });
      const past = pastConversation(storeWith([parent], [build, waited, stop]), fork, "now");

      expect(past.inherited).toEqual([build, stop]);
    });
  });
});
