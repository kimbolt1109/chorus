import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { Store, StoreWriter } from "@/domain/persistence/store.js";

import { BACKENDS, createStepClock, type StoreBackend } from "@tests/support/backends.js";

const ROOMY = { maxEvents: 1_000, maxBytes: 1_000_000 };

function secondOf(n: number): string {
  return new Date(Date.UTC(2026, 11, 6, 12, 0, n)).toISOString();
}

describe.each(BACKENDS)("sqlite store events (%s)", (_name, createBackend) => {
  let backend: StoreBackend;
  let store: Store;

  const append = (fn: (tx: StoreWriter) => void): void => {
    store.transaction(fn);
  };

  beforeEach(() => {
    backend = createBackend();
    store = backend.open(createStepClock());
  });
  afterEach(() => backend.dispose());

  describe("appending", () => {
    it("returns the stored event with its seq, stream, clock time, type and payload", () => {
      const event = store.transaction((tx) => tx.appendEvent("thread:a", { type: "run.upserted" }));
      expect(event).toEqual({
        seq: 1,
        stream: "thread:a",
        at: secondOf(0),
        type: "run.upserted",
        payload: { type: "run.upserted" },
      });
    });

    it("gives strictly increasing seqs across streams", () => {
      const seqs: number[] = [];
      append((tx) => {
        seqs.push(tx.appendEvent("shell", { type: "a" }).seq);
        seqs.push(tx.appendEvent("thread:x", { type: "b" }).seq);
        seqs.push(tx.appendEvent("team:y", { type: "c" }).seq);
        seqs.push(tx.appendEvent("thread:x", { type: "d" }).seq);
      });
      expect(seqs).toEqual([1, 2, 3, 4]);
    });

    it("reports 0 as the head of a stream with no events", () => {
      expect(store.headSeq("shell")).toBe(0);
      expect(store.prunedThrough("shell")).toBe(0);
    });

    it("tracks the head of each stream separately", () => {
      append((tx) => {
        tx.appendEvent("shell", { type: "a" });
        tx.appendEvent("thread:x", { type: "b" });
        tx.appendEvent("shell", { type: "c" });
      });
      expect(store.headSeq("shell")).toBe(3);
      expect(store.headSeq("thread:x")).toBe(2);
      expect(store.headSeq("team:y")).toBe(0);
    });
  });

  describe("reading", () => {
    beforeEach(() => {
      append((tx) => {
        for (let n = 1; n <= 6; n += 1) {
          const event = { type: `event-${n}`, pad: "p".repeat(100) };
          tx.appendEvent(n % 2 === 0 ? "thread:x" : "shell", event);
        }
      });
    });

    it("returns only the events of the stream after the given seq", () => {
      const { events, complete } = store.readEvents("shell", 1, ROOMY);
      expect(events.map((event) => event.seq)).toEqual([3, 5]);
      expect(complete).toBe(true);
    });

    it("returns the whole stream when the cursor is 0", () => {
      expect(store.readEvents("thread:x", 0, ROOMY).events.map((e) => e.seq)).toEqual([2, 4, 6]);
    });

    it("returns an empty complete page when the cursor is at the head", () => {
      expect(store.readEvents("shell", 5, ROOMY)).toEqual({ events: [], complete: true });
    });

    it("returns the stored payload object", () => {
      const first = store.readEvents("shell", 0, ROOMY).events[0];
      expect(first?.payload).toEqual({ type: "event-1", pad: "p".repeat(100) });
      expect(first?.type).toBe("event-1");
    });

    it("cuts the page and reports it incomplete when maxEvents is exceeded", () => {
      const page = store.readEvents("shell", 0, { maxEvents: 2, maxBytes: 1_000_000 });
      expect(page.events.map((event) => event.seq)).toEqual([1, 3]);
      expect(page.complete).toBe(false);
    });

    it("reports a page complete when it holds exactly maxEvents events", () => {
      const page = store.readEvents("shell", 0, { maxEvents: 3, maxBytes: 1_000_000 });
      expect(page.events).toHaveLength(3);
      expect(page.complete).toBe(true);
    });

    it("cuts the page and reports it incomplete when maxBytes is exceeded", () => {
      const oneEventBytes = Buffer.byteLength(
        JSON.stringify({ type: "event-1", pad: "p".repeat(100) }),
      );
      const page = store.readEvents("shell", 0, {
        maxEvents: 100,
        maxBytes: oneEventBytes * 2 + 1,
      });
      expect(page.events.map((event) => event.seq)).toEqual([1, 3]);
      expect(page.complete).toBe(false);
    });

    it("returns an empty incomplete page when the first event alone exceeds maxBytes", () => {
      const page = store.readEvents("shell", 0, { maxEvents: 100, maxBytes: 10 });
      expect(page).toEqual({ events: [], complete: false });
    });
  });

  describe("pruning", () => {
    beforeEach(() => {
      append((tx) => {
        tx.appendEvent("shell", { type: "a" });
        tx.appendEvent("thread:x", { type: "b" });
        tx.appendEvent("shell", { type: "c" });
        tx.appendEvent("thread:x", { type: "d" });
        tx.appendEvent("shell", { type: "e" });
      });
    });

    it("deletes events older than the cutoff and returns how many", () => {
      expect(store.pruneEvents(secondOf(3))).toBe(3);
      expect(store.readEvents("shell", 0, ROOMY).events.map((e) => e.seq)).toEqual([5]);
      expect(store.readEvents("thread:x", 0, ROOMY).events.map((e) => e.seq)).toEqual([4]);
    });

    it("keeps events at or after the cutoff", () => {
      expect(store.pruneEvents(secondOf(0))).toBe(0);
      expect(store.readEvents("shell", 0, ROOMY).events).toHaveLength(3);
    });

    it("records the highest pruned seq of each stream", () => {
      store.pruneEvents(secondOf(3));
      expect(store.prunedThrough("shell")).toBe(3);
      expect(store.prunedThrough("thread:x")).toBe(2);
      expect(store.prunedThrough("team:y")).toBe(0);
    });

    it("never lowers a recorded boundary", () => {
      store.pruneEvents(secondOf(4));
      store.pruneEvents(secondOf(0));
      expect(store.prunedThrough("shell")).toBe(3);
    });

    it("keeps the head of a stream whose events were all pruned", () => {
      store.pruneEvents(secondOf(10));
      expect(store.headSeq("shell")).toBe(5);
      expect(store.prunedThrough("shell")).toBe(5);
    });

    it("keeps handing out increasing seqs after everything was pruned", () => {
      store.pruneEvents(secondOf(10));
      const next = store.transaction((tx) => tx.appendEvent("shell", { type: "f" }));
      expect(next.seq).toBe(6);
    });
  });
});
