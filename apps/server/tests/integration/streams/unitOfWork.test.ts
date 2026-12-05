import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { aProject, aThread } from "@tests/support/entities.js";
import { createStreamRig, RecordingSink, type StreamRig } from "@tests/support/streams.js";

describe("UnitOfWork", () => {
  let rig: StreamRig;

  beforeEach(() => {
    rig = createStreamRig();
  });
  afterEach(() => rig.store.close());

  it("returns the callback result and commits its writes", () => {
    const result = rig.unitOfWork.run((tx) => {
      tx.putProject(aProject());
      return "done";
    });
    expect(result).toBe("done");
    expect(rig.store.getProject("project-1")).not.toBeNull();
  });

  it("publishes the appended events after the commit, in order", () => {
    const sink = new RecordingSink();
    rig.hub.subscribe("shell", null, sink);
    rig.unitOfWork.run((tx) => {
      tx.appendEvent("shell", { type: "a" });
      tx.appendEvent("shell", { type: "b" });
    });
    expect(sink.frames.slice(2)).toEqual([
      { kind: "event", seq: 1, event: { type: "a" } },
      { kind: "event", seq: 2, event: { type: "b" } },
    ]);
  });

  it("publishes nothing while the transaction is still open", () => {
    const sink = new RecordingSink();
    rig.hub.subscribe("shell", null, sink);
    let eventsBeforeCommit = -1;
    rig.unitOfWork.run((tx) => {
      tx.appendEvent("shell", { type: "a" });
      eventsBeforeCommit = sink.eventSeqs().length;
    });
    expect(eventsBeforeCommit).toBe(0);
    expect(sink.eventSeqs()).toEqual([1]);
  });

  it("publishes nothing and stores nothing when the callback throws", () => {
    const sink = new RecordingSink();
    rig.hub.subscribe("shell", null, sink);
    expect(() =>
      rig.unitOfWork.run((tx) => {
        tx.putProject(aProject());
        tx.appendEvent("shell", { type: "a" });
        throw new Error("boom");
      }),
    ).toThrow("boom");

    expect(sink.eventSeqs()).toEqual([]);
    expect(rig.store.getProject("project-1")).toBeNull();
    expect(rig.store.headSeq("shell")).toBe(0);
  });

  it("publishes events across streams to their own subscribers", () => {
    const shell = new RecordingSink();
    const thread = new RecordingSink();
    rig.store.transaction((tx) => tx.putThread(aThread()));
    rig.hub.subscribe("shell", null, shell);
    rig.hub.subscribe("thread:thread-1", null, thread);
    rig.unitOfWork.run((tx) => {
      tx.appendEvent("shell", { type: "a" });
      tx.appendEvent("thread:thread-1", { type: "b" });
    });
    expect(shell.eventSeqs()).toEqual([1]);
    expect(thread.eventSeqs()).toEqual([2]);
  });

  it("lets the callback read its own uncommitted writes", () => {
    const seen = rig.unitOfWork.run((tx) => {
      tx.putProject(aProject());
      return tx.getProject("project-1")?.name;
    });
    expect(seen).toBe("Demo");
  });

  it("publishes nothing for a transaction that appended no events", () => {
    const sink = new RecordingSink();
    rig.hub.subscribe("shell", null, sink);
    rig.unitOfWork.run((tx) => tx.putProject(aProject()));
    expect(sink.kinds()).toEqual(["snapshot", "sync"]);
  });
});
