import type { ThreadEvent } from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { StoredEvent } from "@/domain/persistence/store.js";
import { StreamHub, type StreamSink } from "@/domain/streams/streamHub.js";

import { aRun, anAssistantItem, aThread } from "@tests/support/entities.js";
import { createStreamRig, RecordingSink, type StreamRig } from "@tests/support/streams.js";

const THREAD_STREAM = "thread:thread-1";

describe("StreamHub", () => {
  let rig: StreamRig;

  beforeEach(() => {
    rig = createStreamRig();
  });
  afterEach(() => rig.store.close());

  /** Commits a thread, a run and an item, one event each (seqs 1, 2, 3 on a fresh rig). */
  function writeThreadHistory(): void {
    const thread = aThread();
    const threadEvent: ThreadEvent = { type: "thread.upserted", thread };
    rig.unitOfWork.run((tx) => {
      tx.putThread(thread);
      tx.appendEvent(THREAD_STREAM, threadEvent);
    });
    const run = aRun();
    const runEvent: ThreadEvent = { type: "run.upserted", run };
    rig.unitOfWork.run((tx) => {
      tx.putRun(run);
      tx.appendEvent(THREAD_STREAM, runEvent);
    });
    const item = anAssistantItem("item-1");
    const itemEvent: ThreadEvent = { type: "item.upserted", runId: "run-1", item };
    rig.unitOfWork.run((tx) => {
      tx.putItem("thread-1", "run-1", item);
      tx.appendEvent(THREAD_STREAM, itemEvent);
    });
  }

  describe("subscribing without a cursor", () => {
    it("sends a snapshot and then a sync at the same seq", () => {
      writeThreadHistory();
      const sink = new RecordingSink();
      rig.hub.subscribe(THREAD_STREAM, null, sink);

      expect(sink.kinds()).toEqual(["snapshot", "sync"]);
      expect(sink.frames).toMatchObject([
        { kind: "snapshot", seq: 3, data: { thread: { id: "thread-1" } } },
        { kind: "sync", seq: 3 },
      ]);
    });

    it("sends a snapshot for the shell stream too", () => {
      const sink = new RecordingSink();
      rig.hub.subscribe("shell", null, sink);
      expect(sink.frames).toMatchObject([
        { kind: "snapshot", seq: 0, data: { projects: [], threads: [] } },
        { kind: "sync", seq: 0 },
      ]);
    });
  });

  describe("a refresh", () => {
    it("sends everybody on the stream a new snapshot, and goes on with the events after it", () => {
      writeThreadHistory();
      const sinks = [new RecordingSink(), new RecordingSink()];
      for (const sink of sinks) rig.hub.subscribe(THREAD_STREAM, null, sink);
      const other = new RecordingSink();
      rig.hub.subscribe("shell", null, other);

      rig.hub.refresh(THREAD_STREAM);
      rig.unitOfWork.run((tx) => {
        tx.appendEvent(THREAD_STREAM, { type: "a" });
      });

      for (const sink of sinks) {
        expect(sink.kinds()).toEqual(["snapshot", "sync", "snapshot", "sync", "event"]);
        expect(sink.eventSeqs()).toEqual([4]);
      }
      expect(other.kinds()).toEqual(["snapshot", "sync"]);
    });

    it("sends nothing when nobody is there or the thread is gone", () => {
      const sink = new RecordingSink();
      rig.hub.refresh(THREAD_STREAM);
      writeThreadHistory();
      rig.hub.subscribe(THREAD_STREAM, null, sink);
      rig.unitOfWork.run((tx) => tx.deleteThread("thread-1"));
      rig.hub.refresh(THREAD_STREAM);
      expect(sink.kinds()).toEqual(["snapshot", "sync"]);
    });
  });

  describe("resuming", () => {
    it("sends only the missing events and then a sync", () => {
      writeThreadHistory();
      const sink = new RecordingSink();
      rig.hub.subscribe(THREAD_STREAM, 1, sink);

      expect(sink.kinds()).toEqual(["event", "event", "sync"]);
      expect(sink.eventSeqs()).toEqual([2, 3]);
      expect(sink.frames[0]).toMatchObject({ event: { type: "run.upserted" } });
      expect(sink.frames[2]).toEqual({ kind: "sync", seq: 3 });
    });

    it("sends only a sync when the cursor is at the head", () => {
      writeThreadHistory();
      const sink = new RecordingSink();
      rig.hub.subscribe(THREAD_STREAM, 3, sink);
      expect(sink.frames).toEqual([{ kind: "sync", seq: 3 }]);
    });

    it("sends a snapshot when more events are missing than the event limit allows", () => {
      rig.store.close();
      rig = createStreamRig({ limits: { maxEvents: 2, maxBytes: 1_048_576 } });
      writeThreadHistory();
      const sink = new RecordingSink();
      rig.hub.subscribe(THREAD_STREAM, 0, sink);
      expect(sink.kinds()).toEqual(["snapshot", "sync"]);
    });

    it("sends a snapshot when the missing events are larger than the byte limit", () => {
      rig.store.close();
      rig = createStreamRig({ limits: { maxEvents: 100, maxBytes: 200 } });
      writeThreadHistory();
      const sink = new RecordingSink();
      rig.hub.subscribe(THREAD_STREAM, 0, sink);
      expect(sink.kinds()).toEqual(["snapshot", "sync"]);
    });

    it("sends a snapshot when the cursor is below the pruned-through boundary", () => {
      writeThreadHistory();
      rig.store.pruneEvents("2999-01-01T00:00:00.000Z");
      rig.unitOfWork.run((tx) => {
        tx.appendEvent(THREAD_STREAM, { type: "run.upserted" });
      });
      const sink = new RecordingSink();
      rig.hub.subscribe(THREAD_STREAM, 1, sink);
      expect(sink.kinds()).toEqual(["snapshot", "sync"]);
    });

    it("replays from a cursor exactly at the pruned-through boundary", () => {
      writeThreadHistory();
      rig.store.pruneEvents("2999-01-01T00:00:00.000Z");
      rig.unitOfWork.run((tx) => {
        tx.appendEvent(THREAD_STREAM, { type: "run.upserted" });
      });
      const sink = new RecordingSink();
      rig.hub.subscribe(THREAD_STREAM, 3, sink);
      expect(sink.kinds()).toEqual(["event", "sync"]);
      expect(sink.eventSeqs()).toEqual([4]);
    });

    it("sends a snapshot when the cursor is ahead of the stream", () => {
      writeThreadHistory();
      const sink = new RecordingSink();
      rig.hub.subscribe(THREAD_STREAM, 99, sink);
      expect(sink.kinds()).toEqual(["snapshot", "sync"]);
    });

    it("ends with an error when afterSeq is NaN, negative or fractional", () => {
      writeThreadHistory();
      for (const bad of [Number.NaN, -1, 1.5, Number.POSITIVE_INFINITY]) {
        const sink = new RecordingSink();
        rig.hub.subscribe(THREAD_STREAM, bad, sink);
        expect(sink.frames).toEqual([
          { kind: "end", reason: "error", message: "afterSeq must be a non-negative integer" },
        ]);
      }
    });
  });

  describe("a stream that no longer exists", () => {
    it("ends with reason removed when the thread does not exist", () => {
      const sink = new RecordingSink();
      rig.hub.subscribe("thread:ghost", null, sink);
      expect(sink.frames).toEqual([{ kind: "end", reason: "removed" }]);
    });

    it("ends with reason removed when a missing thread is resumed from a cursor above its head", () => {
      const sink = new RecordingSink();
      rig.hub.subscribe("thread:ghost", 5, sink);
      expect(sink.frames).toEqual([{ kind: "end", reason: "removed" }]);
    });

    it("ends with reason removed when a missing thread is resumed from cursor 0", () => {
      const sink = new RecordingSink();
      rig.hub.subscribe("thread:ghost", 0, sink);
      expect(sink.frames).toEqual([{ kind: "end", reason: "removed" }]);
    });

    it("ends with reason removed when a missing team run is resumed from cursor 0", () => {
      const sink = new RecordingSink();
      rig.hub.subscribe("team:ghost", 0, sink);
      expect(sink.frames).toEqual([{ kind: "end", reason: "removed" }]);
    });

    it("ends with reason removed when a deleted thread still has events to replay", () => {
      writeThreadHistory();
      rig.unitOfWork.run((tx) => tx.deleteThread("thread-1"));
      const sink = new RecordingSink();
      rig.hub.subscribe(THREAD_STREAM, 1, sink);
      expect(sink.frames).toEqual([{ kind: "end", reason: "removed" }]);
    });

    it("sends nothing after the end frame when events arrive later", () => {
      const sink = new RecordingSink();
      rig.hub.subscribe("thread:ghost", 0, sink);
      rig.unitOfWork.run((tx) => {
        tx.appendEvent("thread:ghost", { type: "run.upserted" });
      });
      expect(sink.kinds()).toEqual(["end"]);
    });

    it("sends nothing later to a subscription that ended", () => {
      const sink = new RecordingSink();
      rig.hub.subscribe("thread:thread-1", null, sink);
      writeThreadHistory();
      expect(sink.eventSeqs()).toEqual([]);
    });

    it("ends with reason error and the message when reading the snapshot fails", () => {
      const hub = new StreamHub({
        store: rig.store,
        snapshot: () => {
          throw new Error("disk on fire");
        },
        limits: { maxEvents: 10, maxBytes: 1000 },
      });
      const sink = new RecordingSink();
      hub.subscribe("shell", null, sink);
      expect(sink.frames).toEqual([{ kind: "end", reason: "error", message: "disk on fire" }]);
    });
  });

  describe("live delivery", () => {
    it("delivers events committed after subscribing", () => {
      const sink = new RecordingSink();
      rig.hub.subscribe("shell", null, sink);
      rig.unitOfWork.run((tx) => {
        tx.appendEvent("shell", { type: "project.removed" });
      });
      expect(sink.kinds()).toEqual(["snapshot", "sync", "event"]);
      expect(sink.frames[2]).toEqual({
        kind: "event",
        seq: 1,
        event: { type: "project.removed" },
      });
    });

    it("delivers live events after a resume replay", () => {
      writeThreadHistory();
      const sink = new RecordingSink();
      rig.hub.subscribe(THREAD_STREAM, 2, sink);
      rig.unitOfWork.run((tx) => {
        tx.appendEvent(THREAD_STREAM, { type: "run.upserted" });
      });
      expect(sink.eventSeqs()).toEqual([3, 4]);
    });

    it("delivers only the events of the subscribed stream", () => {
      const sink = new RecordingSink();
      rig.hub.subscribe("shell", null, sink);
      rig.unitOfWork.run((tx) => {
        tx.appendEvent("thread:b", { type: "x" });
        tx.appendEvent("shell", { type: "y" });
        tx.appendEvent("team:c", { type: "z" });
      });
      expect(sink.eventSeqs()).toEqual([2]);
    });

    it("delivers a batch of events in seq order", () => {
      const sink = new RecordingSink();
      rig.hub.subscribe("shell", null, sink);
      rig.unitOfWork.run((tx) => {
        tx.appendEvent("shell", { type: "a" });
        tx.appendEvent("shell", { type: "b" });
        tx.appendEvent("shell", { type: "c" });
      });
      expect(sink.eventSeqs()).toEqual([1, 2, 3]);
    });

    it("delivers an event committed by the sink after the sync frame, not between the opening frames", () => {
      const sink = new RecordingSink();
      let committed = false;
      rig.hub.subscribe("shell", null, {
        send(frame) {
          sink.send(frame);
          if (!committed) {
            committed = true;
            rig.unitOfWork.run((tx) => {
              tx.appendEvent("shell", { type: "reentrant" });
            });
          }
        },
      });
      expect(sink.kinds()).toEqual(["snapshot", "sync", "event"]);
      expect(sink.frames[1]).toEqual({ kind: "sync", seq: 0 });
      expect(sink.eventSeqs()).toEqual([1]);
    });

    it("delivers an event committed by the sink while it receives a resume replay after the sync frame", () => {
      writeThreadHistory();
      const sink = new RecordingSink();
      let committed = false;
      rig.hub.subscribe(THREAD_STREAM, 1, {
        send(frame) {
          sink.send(frame);
          if (!committed) {
            committed = true;
            rig.unitOfWork.run((tx) => {
              tx.appendEvent(THREAD_STREAM, { type: "run.upserted" });
            });
          }
        },
      });
      expect(sink.kinds()).toEqual(["event", "event", "sync", "event"]);
      expect(sink.eventSeqs()).toEqual([2, 3, 4]);
    });

    it("delivers an event to every subscriber when the first one commits another while receiving it", () => {
      const first = new RecordingSink();
      const second = new RecordingSink();
      let committed = false;
      rig.hub.subscribe("shell", null, {
        send(frame) {
          first.send(frame);
          if (frame.kind === "event" && !committed) {
            committed = true;
            rig.unitOfWork.run((tx) => {
              tx.appendEvent("shell", { type: "reentrant" });
            });
          }
        },
      });
      rig.hub.subscribe("shell", null, second);

      rig.unitOfWork.run((tx) => {
        tx.appendEvent("shell", { type: "a" });
      });

      expect(first.eventSeqs()).toEqual([1, 2]);
      expect(second.eventSeqs()).toEqual([1, 2]);
    });

    it("delivers a whole batch before the events a sink commits while receiving it", () => {
      const first = new RecordingSink();
      const second = new RecordingSink();
      let committed = false;
      rig.hub.subscribe("shell", null, {
        send(frame) {
          first.send(frame);
          if (frame.kind === "event" && !committed) {
            committed = true;
            rig.unitOfWork.run((tx) => {
              tx.appendEvent("shell", { type: "reentrant" });
            });
          }
        },
      });
      rig.hub.subscribe("shell", null, second);

      rig.unitOfWork.run((tx) => {
        tx.appendEvent("shell", { type: "a" });
        tx.appendEvent("shell", { type: "b" });
      });

      expect(first.eventSeqs()).toEqual([1, 2, 3]);
      expect(second.eventSeqs()).toEqual([1, 2, 3]);
    });

    it("does not send an event twice to a subscriber added while that event is being delivered", () => {
      const late = new RecordingSink();
      let added = false;
      rig.hub.subscribe("shell", null, {
        send(frame) {
          if (frame.kind === "event" && !added) {
            added = true;
            rig.hub.subscribe("shell", null, late);
          }
        },
      });

      rig.unitOfWork.run((tx) => {
        tx.appendEvent("shell", { type: "a" });
      });

      expect(late.kinds()).toEqual(["snapshot", "sync"]);
      expect(late.frames[0]).toMatchObject({ seq: 1 });
    });

    it("serves several subscribers of one stream", () => {
      const first = new RecordingSink();
      const second = new RecordingSink();
      rig.hub.subscribe("shell", null, first);
      rig.hub.subscribe("shell", null, second);
      rig.unitOfWork.run((tx) => {
        tx.appendEvent("shell", { type: "a" });
      });
      expect(first.eventSeqs()).toEqual([1]);
      expect(second.eventSeqs()).toEqual([1]);
    });
  });

  describe("duplicates", () => {
    it("does not send an event twice when it is published again", () => {
      const sink = new RecordingSink();
      rig.hub.subscribe("shell", null, sink);
      const events: StoredEvent[] = [];
      rig.unitOfWork.run((tx) => {
        events.push(tx.appendEvent("shell", { type: "a" }));
      });
      rig.hub.publish(events);
      expect(sink.eventSeqs()).toEqual([1]);
    });

    it("does not send an event the snapshot already covers when it is published late", () => {
      let committed: StoredEvent | undefined;
      rig.store.transaction((tx) => {
        committed = tx.appendEvent("shell", { type: "a" });
      });
      const sink = new RecordingSink();
      rig.hub.subscribe("shell", null, sink);
      if (committed === undefined) throw new Error("the event was not appended");
      rig.hub.publish([committed]);
      expect(sink.kinds()).toEqual(["snapshot", "sync"]);
    });

    it("does not send an event the resume replay already covers when it is published late", () => {
      let committed: StoredEvent | undefined;
      rig.store.transaction((tx) => {
        committed = tx.appendEvent("shell", { type: "a" });
      });
      const sink = new RecordingSink();
      rig.hub.subscribe("shell", 0, sink);
      if (committed === undefined) throw new Error("the event was not appended");
      rig.hub.publish([committed]);
      expect(sink.eventSeqs()).toEqual([1]);
    });
  });

  describe("unsubscribing", () => {
    it("stops delivery once the returned function is called", () => {
      const sink = new RecordingSink();
      const unsubscribe = rig.hub.subscribe("shell", null, sink);
      unsubscribe();
      rig.unitOfWork.run((tx) => {
        tx.appendEvent("shell", { type: "a" });
      });
      expect(sink.eventSeqs()).toEqual([]);
    });

    it("keeps serving the other subscribers", () => {
      const leaving = new RecordingSink();
      const staying = new RecordingSink();
      const unsubscribe = rig.hub.subscribe("shell", null, leaving);
      rig.hub.subscribe("shell", null, staying);
      unsubscribe();
      rig.unitOfWork.run((tx) => {
        tx.appendEvent("shell", { type: "a" });
      });
      expect(staying.eventSeqs()).toEqual([1]);
    });

    it("is safe to call twice", () => {
      const unsubscribe = rig.hub.subscribe("shell", null, new RecordingSink());
      unsubscribe();
      expect(() => unsubscribe()).not.toThrow();
    });
  });

  describe("a sink that throws", () => {
    class FailingSink implements StreamSink {
      calls = 0;
      constructor(private readonly failAfter: number) {}
      send(): void {
        this.calls += 1;
        if (this.calls > this.failAfter) throw new Error("socket closed");
      }
    }

    it("is removed when a live event cannot be delivered", () => {
      const failing = new FailingSink(2);
      const healthy = new RecordingSink();
      rig.hub.subscribe("shell", null, failing);
      rig.hub.subscribe("shell", null, healthy);

      rig.unitOfWork.run((tx) => {
        tx.appendEvent("shell", { type: "a" });
      });
      rig.unitOfWork.run((tx) => {
        tx.appendEvent("shell", { type: "b" });
      });

      expect(failing.calls).toBe(3);
      expect(healthy.eventSeqs()).toEqual([1, 2]);
    });

    it("is not registered when it fails during the initial frames", () => {
      const failing = new FailingSink(0);
      const unsubscribe = rig.hub.subscribe("shell", null, failing);
      rig.unitOfWork.run((tx) => {
        tx.appendEvent("shell", { type: "a" });
      });
      expect(failing.calls).toBe(1);
      expect(() => unsubscribe()).not.toThrow();
    });
  });
});
