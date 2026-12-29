import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { StoreWriter } from "@/domain/persistence/store.js";
import { StoreRefusedError, type RefusalReason } from "@/domain/persistence/storeRefused.js";
import { recordingLogger } from "@tests/support/loggers.js";

import { LateWrites, TELL_AFTER_MS } from "./lateWrites.js";

function setUp() {
  const { logger, entries } = recordingLogger();
  const database: { refuses: RefusalReason | null; tries: number } = { refuses: null, tries: 0 };
  const saved: string[] = [];
  const items: unknown[] = [];
  const refreshed: string[] = [];
  const tx = {
    getThread: () => ({}),
    getRun: () => ({}),
    putItem: (threadId: string, runId: string, item: unknown) => items.push(item),
    appendEvent: () => undefined,
  } as unknown as StoreWriter;
  const attempt = (work: () => void): void => {
    database.tries += 1;
    if (database.refuses !== null) throw new StoreRefusedError(database.refuses);
    work();
  };
  const lateWrites = new LateWrites({
    unitOfWork: { run: (write) => attempt(() => write(tx)) },
    logger,
    currentRunId: () => "run-1",
    refresh: (threadId) => refreshed.push(threadId),
  });
  const write = (threadId: string, what: string) =>
    lateWrites.make(threadId, () => attempt(() => saved.push(what)));
  return { lateWrites, database, saved, items, refreshed, write, entries };
}

describe("LateWrites", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("makes a write at once while the database takes them", () => {
    const { write, saved } = setUp();
    write("a", "one");
    expect(saved).toEqual(["one"]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps refused writes in their order and makes them once the database takes them", () => {
    const { write, saved, database } = setUp();
    database.refuses = "full";
    write("a", "one");
    write("a", "two");
    vi.advanceTimersByTime(20_000);
    expect(saved).toEqual([]);

    database.refuses = null;
    write("a", "three");
    expect(saved).toEqual([]);
    vi.advanceTimersByTime(15_000);

    expect(saved).toEqual(["one", "two", "three"]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("tries less and less often, but at least every fifteen seconds", () => {
    const { write, database } = setUp();
    database.refuses = "full";
    write("a", "one");
    const triesIn = (ms: number): number => {
      const before = database.tries;
      vi.advanceTimersByTime(ms);
      return database.tries - before;
    };
    expect(triesIn(15_000)).toBe(4);
    expect(triesIn(60_000)).toBeLessThanOrEqual(5);
    expect(triesIn(60_000)).toBe(4);
  });

  it("throws an error that no later try can mend, and goes on past one", () => {
    const { lateWrites, write, saved, database, entries } = setUp();
    const broken = (): void => {
      throw new Error("unreadable row");
    };
    expect(() => lateWrites.make("a", broken)).toThrow("unreadable row");

    database.refuses = "full";
    write("a", "one");
    lateWrites.make("a", broken);
    write("a", "two");
    database.refuses = null;
    vi.advanceTimersByTime(1_000);

    expect(saved).toEqual(["one", "two"]);
    expect(entries.map(({ message }) => message)).toContain("a kept write of a chat failed");
  });

  it("does not try another chat's write while the database is locked, since each try takes long", () => {
    const { write, database } = setUp();
    database.refuses = "locked";
    write("a", "one");
    write("b", "two");
    expect(database.tries).toBe(1);
    vi.advanceTimersByTime(1_000);
    expect(database.tries).toBe(2);
  });

  it("still tries another chat's write on a full disk, where a small one can find room", () => {
    const { write, database } = setUp();
    database.refuses = "full";
    write("a", "one");
    write("b", "two");
    expect(database.tries).toBe(2);
  });

  it("tells the owner once, after a minute, and takes it back when all is saved", () => {
    const { lateWrites, write, database, refreshed, items } = setUp();
    database.refuses = "full";
    write("a", "one");
    vi.advanceTimersByTime(TELL_AFTER_MS - 1_000);
    expect(lateWrites.unsavedNotice("a")).toBeNull();
    vi.advanceTimersByTime(1_000);
    expect(lateWrites.unsavedNotice("a")).toMatchObject({
      runId: "run-1",
      item: { type: "notice", level: "warning" },
    });
    vi.advanceTimersByTime(120_000);
    expect(refreshed).toEqual(["a"]);

    database.refuses = null;
    vi.advanceTimersByTime(15_000);
    expect(lateWrites.unsavedNotice("a")).toBeNull();
    expect(items).toMatchObject([{ id: "not-saved-run-1", level: "info" }]);
  });

  it("says nothing about a refusal that was over within the minute", () => {
    const { write, database, refreshed, items } = setUp();
    database.refuses = "locked";
    write("a", "one");
    vi.advanceTimersByTime(10_000);
    database.refuses = null;
    vi.advanceTimersByTime(TELL_AFTER_MS);
    expect(refreshed).toEqual([]);
    expect(items).toEqual([]);
  });

  it("catches a chat up before a newer write, or throws why it cannot", () => {
    const { lateWrites, write, saved, database } = setUp();
    lateWrites.catchUp("a");
    database.refuses = "full";
    write("a", "one");
    expect(() => lateWrites.catchUp("a")).toThrow("because the disk is full");
    database.refuses = null;
    lateWrites.catchUp("a");
    expect(saved).toEqual(["one"]);
  });

  it("drops what a deleted chat still had to save", () => {
    const { lateWrites, write, saved, database } = setUp();
    database.refuses = "full";
    write("a", "one");
    lateWrites.forget("a");
    database.refuses = null;
    vi.advanceTimersByTime(15_000);
    expect(saved).toEqual([]);
  });

  it("tries one last time when it stops, and logs what is lost", () => {
    const first = setUp();
    first.database.refuses = "full";
    first.write("a", "one");
    first.database.refuses = null;
    first.lateWrites.stop();
    expect(first.saved).toEqual(["one"]);

    const second = setUp();
    second.database.refuses = "full";
    second.write("a", "one");
    second.lateWrites.stop();
    expect(second.entries.at(-1)).toMatchObject({
      level: "error",
      message: "the end of a chat was lost",
      fields: { threadId: "a", count: 1 },
    });
    expect(vi.getTimerCount()).toBe(0);
  });
});
