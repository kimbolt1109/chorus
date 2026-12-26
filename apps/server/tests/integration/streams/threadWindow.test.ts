import {
  applyThreadEvent,
  ThreadSnapshotSchema,
  TurnItemSchema,
  type Run,
  type ThreadItem,
  type TurnItem,
} from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { Store } from "@/domain/persistence/store.js";
import { readSnapshot } from "@/domain/streams/snapshots.js";
import { readThreadWindow, THREAD_WINDOW_MAX_BYTES } from "@/domain/streams/threadWindow.js";
import { openSqliteStore } from "@/infrastructure/persistence/sqliteStore.js";

import { createStepClock } from "@tests/support/backends.js";
import { aRequestWithId, aRun, anAssistantItem, aThread } from "@tests/support/entities.js";

const MB = 1024 * 1024;

describe("how much of a thread one window holds", () => {
  let store: Store;

  beforeEach(() => {
    store = openSqliteStore({ path: ":memory:", clock: createStepClock() });
    store.transaction((tx) => tx.putThread(aThread()));
  });
  afterEach(() => store.close());

  function addRun(ordinal: number, items: TurnItem[], overrides: Partial<Run> = {}): string {
    const id = `run-${ordinal}`;
    store.transaction((tx) => {
      tx.putRun({ ...aRun({ id, ordinal }), ...overrides });
      for (const item of items) tx.putItem("thread-1", id, item);
    });
    return id;
  }

  const messages = (count: number, bytes: number): TurnItem[] =>
    Array.from({ length: count }, (_, n) => anAssistantItem(`item-${n}`, "x".repeat(bytes)));

  const keys = (items: readonly ThreadItem[]): string[] =>
    items.map(({ runId, item }) => `${runId}/${item.id}`);

  const snapshot = () => {
    const read = readSnapshot(store, "thread:thread-1", {
      threadRuns: 10,
      teamMessages: 1,
      providers: () => [],
    });
    return ThreadSnapshotSchema.parse(read?.data);
  };

  it("sends a heavy thread in pages under 3 MB that together hold every item once", () => {
    for (let ordinal = 1; ordinal <= 10; ordinal += 1) addRun(ordinal, messages(100, 6_000));

    const first = snapshot();
    expect(JSON.stringify(first).length).toBeLessThan(3 * MB);
    expect(first.runs.map((run) => run.ordinal)).toEqual([8, 9, 10]);
    expect(first.hasOlder).toBe(true);

    const seen = keys(first.items);
    let oldest = 8;
    for (let hasOlder = true; hasOlder;) {
      const page = readThreadWindow(store, "thread-1", { beforeOrdinal: oldest, maxRuns: 10 });
      expect(JSON.stringify(page).length).toBeLessThan(3 * MB);
      seen.unshift(...keys(page.items));
      oldest = page.runs[0]?.ordinal ?? 0;
      hasOlder = page.hasOlder;
    }
    expect(oldest).toBe(1);
    expect(seen).toHaveLength(1_000);
    expect(new Set(seen).size).toBe(1_000);
  });

  it("sends a thread under the budget whole", () => {
    for (let ordinal = 1; ordinal <= 10; ordinal += 1) addRun(ordinal, messages(10, 1_000));
    const window = snapshot();
    expect(window.runs).toHaveLength(10);
    expect(window.items).toHaveLength(100);
    expect(window.hasOlder).toBe(false);
  });

  it("counts requests and the run's own message too", () => {
    addRun(1, messages(1, 100));
    addRun(2, messages(1, 100), { input: { text: "y".repeat(600), attachments: [] } });
    store.transaction((tx) => {
      const large = aRequestWithId("large", { runId: "run-3" });
      tx.putRun(aRun({ id: "run-3", ordinal: 3 }));
      tx.putRequest({ ...large, request: { ...large.request, title: "z".repeat(600) } });
    });
    const ordinals = (maxBytes: number) =>
      readThreadWindow(store, "thread-1", { maxRuns: 10, maxBytes }).runs.map((r) => r.ordinal);
    expect(ordinals(5_000)).toEqual([1, 2, 3]);
    expect(ordinals(2_600)).toEqual([2, 3]);
    expect(ordinals(1_500)).toEqual([3]);
  });

  describe("when the newest run alone is over the budget", () => {
    it("holds its newest entries, says how many are left out and keeps to the budget", () => {
      addRun(1, messages(1, 10));
      addRun(2, messages(1_000, 6_000));

      const window = snapshot();

      expect(window.runs.map((run) => run.ordinal)).toEqual([2]);
      expect(window.hasOlder).toBe(true);
      const [line, ...rest] = window.items;
      expect(line).toEqual({
        runId: "run-2",
        item: {
          type: "notice",
          id: "run-2:earlier-entries",
          status: "completed",
          level: "info",
          text: `This turn is very long. ${1_000 - rest.length} earlier entries are not shown.`,
        },
      });
      expect(rest.at(-1)?.item.id).toBe("item-999");
      expect(rest[0]?.item.id).toBe(`item-${1_000 - rest.length}`);
      const bytes = JSON.stringify(rest.map(({ item }) => item)).length;
      expect(bytes).toBeLessThan(THREAD_WINDOW_MAX_BYTES * 1.01);
      expect(bytes).toBeGreaterThan(THREAD_WINDOW_MAX_BYTES * 0.98);
    });

    it("never stores the line it adds", () => {
      addRun(1, messages(10, 1_000));
      readThreadWindow(store, "thread-1", { maxRuns: 1, maxBytes: 3_000 });
      expect(store.listItems(["run-1"])).toHaveLength(10);
    });

    it("holds the newest entry even when that one is over the budget", () => {
      addRun(1, messages(3, 5_000));
      const { items } = readThreadWindow(store, "thread-1", { maxRuns: 1, maxBytes: 100 });
      expect(items.map(({ item }) => item.id)).toEqual(["run-1:earlier-entries", "item-2"]);
      expect(items[0]?.item).toMatchObject({
        text: "This turn is very long. 2 earlier entries are not shown.",
      });
    });

    it("keeps older entries that still work and those the newest ones are nested under", () => {
      const nested = (id: string, parentItemId?: string): TurnItem =>
        TurnItemSchema.parse({ ...anAssistantItem(id, "x".repeat(1_000)), parentItemId });
      addRun(
        1,
        [
          { ...anAssistantItem("still-running"), status: "running" },
          nested("outer"),
          nested("dropped"),
          nested("inner", "outer"),
          nested("dropped-too"),
          nested("leaf", "inner"),
          nested("last"),
        ],
        { status: "running" },
      );
      const { items } = readThreadWindow(store, "thread-1", { maxRuns: 1, maxBytes: 2_500 });
      expect(items.map(({ item }) => item.id)).toEqual([
        "run-1:earlier-entries",
        "still-running",
        "outer",
        "inner",
        "leaf",
        "last",
      ]);
      expect(items[0]?.item).toMatchObject({ text: expect.stringContaining("2 earlier entries") });
    });
  });

  describe("while a long turn still works", () => {
    const text = (items: readonly ThreadItem[]): string[] =>
      items.flatMap(({ item }) => (item.type === "notice" ? [item.text] : []));

    it("holds that turn, shortened, when a message is queued behind it, and stays current", () => {
      addRun(1, messages(1, 10));
      addRun(2, messages(400, 6_000), { status: "running" });
      addRun(3, [], { status: "queued" });

      const window = snapshot();

      expect(window.runs.map((run) => run.ordinal)).toEqual([2, 3]);
      expect(window.hasOlder).toBe(true);
      expect(window.items.at(-1)?.item.id).toBe("item-399");
      expect(text(window.items)).toEqual([
        `This turn is very long. ${401 - window.items.length} earlier entries are not shown.`,
      ]);
      expect(JSON.stringify(window).length).toBeLessThan(THREAD_WINDOW_MAX_BYTES * 1.05);

      const live = [
        { type: "item.upserted", runId: "run-2", item: anAssistantItem("item-400") },
        { type: "run.upserted", run: aRun({ id: "run-2", ordinal: 2, status: "completed" }) },
      ] as const;
      const after = live.reduce<typeof window | null>(
        (state, event) => state && applyThreadEvent(state, event),
        window,
      );
      expect(after?.runs.map((run) => [run.id, run.status])).toEqual([
        ["run-2", "completed"],
        ["run-3", "queued"],
      ]);
      expect(after?.items).toHaveLength(window.items.length + 1);

      const older = readThreadWindow(store, "thread-1", { beforeOrdinal: 2, maxRuns: 10 });
      expect(keys(older.items)).toEqual(["run-1/item-0"]);
    });

    it("cuts only the heavy turns, evenly, when one was put before a waiting message", () => {
      addRun(1, messages(30, 1_000), { status: "running" });
      addRun(2, messages(2, 100), { status: "interrupted" });
      addRun(3, messages(30, 1_000), { status: "completed" });
      addRun(4, [], { status: "queued" });

      const { runs, items } = readThreadWindow(store, "thread-1", {
        maxRuns: 10,
        maxBytes: 22_000,
      });

      expect(runs.map((run) => run.ordinal)).toEqual([1, 2, 3, 4]);
      const held = (runId: string) => items.filter((entry) => entry.runId === runId).length;
      expect(held("run-2")).toBe(2);
      expect(held("run-1")).toBe(held("run-3"));
      expect(held("run-1")).toBeGreaterThan(5);
      expect(text(items)).toHaveLength(2);
      expect(JSON.stringify(items).length).toBeLessThan(25_000);
    });

    it("holds that turn when more messages are queued than a snapshot has turns", () => {
      store.transaction((tx) => tx.putThread(aThread({ status: "running", queuedCount: 12 })));
      addRun(1, messages(1, 10), { status: "running" });
      for (let ordinal = 2; ordinal <= 13; ordinal += 1) addRun(ordinal, [], { status: "queued" });

      expect(snapshot().runs.map((run) => run.ordinal)[0]).toBe(1);
    });
  });

  it("pages past runs that cannot be read", () => {
    for (let ordinal = 1; ordinal <= 6; ordinal += 1) {
      addRun(ordinal, messages(1, 10), ordinal > 3 ? { mode: "from-2028" as Run["mode"] } : {});
    }
    const window = readThreadWindow(store, "thread-1", { maxRuns: 2 });
    expect(window.runs.map((run) => run.ordinal)).toEqual([2, 3]);
    expect(window.hasOlder).toBe(true);
  });
});
