import { describe, expect, it } from "vitest";

import { applyThreadEvent } from "./applyEvents.js";
import {
  emptyThread,
  itemKeys,
  message,
  request,
  run,
  thread,
  threadItem,
} from "./applyEvents.fixtures.js";
import type { ThreadSnapshot } from "./streams.js";

describe("applyThreadEvent", () => {
  it("replaces the thread only when the ids match", () => {
    const state = emptyThread();
    const renamed = applyThreadEvent(state, {
      type: "thread.upserted",
      thread: thread("t1", { title: "Renamed" }),
    });
    expect(renamed?.thread.title).toBe("Renamed");
    expect(applyThreadEvent(state, { type: "thread.upserted", thread: thread("other") })).toBe(
      state,
    );
  });

  it("returns null when this thread is removed and the same state when another is", () => {
    const state = emptyThread();
    expect(applyThreadEvent(state, { type: "thread.removed", threadId: "t1" })).toBeNull();
    expect(applyThreadEvent(state, { type: "thread.removed", threadId: "t9" })).toBe(state);
  });

  it("keeps runs sorted by ordinal and replaces a run with the same id", () => {
    let state: ThreadSnapshot = emptyThread();
    state = applyThreadEvent(state, { type: "run.upserted", run: run("r2", 2) }) ?? state;
    state = applyThreadEvent(state, { type: "run.upserted", run: run("r1", 1) }) ?? state;
    state =
      applyThreadEvent(state, {
        type: "run.upserted",
        run: { ...run("r2", 2), status: "failed" },
      }) ?? state;
    expect(state.runs.map((entry) => `${entry.id}:${entry.status}`)).toEqual([
      "r1:completed",
      "r2:failed",
    ]);
  });

  it("ignores a run that belongs to another thread", () => {
    const state = emptyThread();
    expect(applyThreadEvent(state, { type: "run.upserted", run: run("r1", 1, "other") })).toBe(
      state,
    );
  });

  it("replaces an existing item in place when the run and item id match", () => {
    const state: ThreadSnapshot = {
      ...emptyThread(),
      runs: [run("r1", 1)],
      items: [threadItem("r1", "a"), threadItem("r1", "b"), threadItem("r1", "c")],
    };
    const next = applyThreadEvent(state, {
      type: "item.upserted",
      runId: "r1",
      item: message("b", "updated"),
    });
    expect(next?.items.map((entry) => entry.item.id)).toEqual(["a", "b", "c"]);
    expect(next?.items[1]?.item).toMatchObject({ text: "updated" });
  });

  it("treats the same item id in different runs as different items", () => {
    const state: ThreadSnapshot = {
      ...emptyThread(),
      runs: [run("r1", 1), run("r2", 2)],
      items: [threadItem("r1", "a"), threadItem("r2", "a")],
    };
    const next = applyThreadEvent(state, {
      type: "item.upserted",
      runId: "r2",
      item: message("a", "second"),
    });
    expect(next?.items[0]?.item).toMatchObject({ text: "a" });
    expect(next?.items[1]?.item).toMatchObject({ text: "second" });
  });

  it("places a new item right after the last item of the same run", () => {
    const state: ThreadSnapshot = {
      ...emptyThread(),
      runs: [run("r1", 1), run("r2", 2)],
      items: [threadItem("r1", "a"), threadItem("r1", "b"), threadItem("r2", "x")],
    };
    const next = applyThreadEvent(state, {
      type: "item.upserted",
      runId: "r1",
      item: message("c"),
    });
    expect(next && itemKeys(next)).toEqual(["r1:a", "r1:b", "r1:c", "r2:x"]);
  });

  it("places the first item of a run before the first item of a higher-ordinal run", () => {
    const state: ThreadSnapshot = {
      ...emptyThread(),
      runs: [run("r1", 1), run("r2", 2), run("r3", 3)],
      items: [threadItem("r1", "a"), threadItem("r3", "z")],
    };
    const next = applyThreadEvent(state, {
      type: "item.upserted",
      runId: "r2",
      item: message("m"),
    });
    expect(next && itemKeys(next)).toEqual(["r1:a", "r2:m", "r3:z"]);
  });

  it("places the first item of the newest run at the end", () => {
    const state: ThreadSnapshot = {
      ...emptyThread(),
      runs: [run("r1", 1), run("r2", 2)],
      items: [threadItem("r1", "a")],
    };
    const next = applyThreadEvent(state, {
      type: "item.upserted",
      runId: "r2",
      item: message("m"),
    });
    expect(next && itemKeys(next)).toEqual(["r1:a", "r2:m"]);
  });

  it("places an item of an unknown run at the end", () => {
    const state: ThreadSnapshot = {
      ...emptyThread(),
      runs: [run("r1", 1)],
      items: [threadItem("r1", "a")],
    };
    const next = applyThreadEvent(state, {
      type: "item.upserted",
      runId: "ghost",
      item: message("m"),
    });
    expect(next && itemKeys(next)).toEqual(["r1:a", "ghost:m"]);
  });

  it("upserts a request by its request id", () => {
    let state: ThreadSnapshot = emptyThread();
    state = applyThreadEvent(state, { type: "request.upserted", request: request("q1") }) ?? state;
    state = applyThreadEvent(state, { type: "request.upserted", request: request("q2") }) ?? state;
    state =
      applyThreadEvent(state, {
        type: "request.upserted",
        request: request("q1", "answered"),
      }) ?? state;
    expect(state.requests.map((entry) => `${entry.request.id}:${entry.status}`)).toEqual([
      "q1:answered",
      "q2:open",
    ]);
  });

  it("ignores a request that belongs to another thread", () => {
    const state = emptyThread();
    expect(
      applyThreadEvent(state, {
        type: "request.upserted",
        request: request("q1", "open", "other"),
      }),
    ).toBe(state);
  });

  it("does not mutate the input state or its arrays", () => {
    const state: ThreadSnapshot = {
      ...emptyThread(),
      runs: [run("r1", 1)],
      items: [threadItem("r1", "a")],
    };
    const frozen = structuredClone(state);
    applyThreadEvent(state, { type: "item.upserted", runId: "r1", item: message("b") });
    applyThreadEvent(state, { type: "run.upserted", run: run("r0", 0) });
    applyThreadEvent(state, { type: "request.upserted", request: request("q1") });
    expect(state).toEqual(frozen);
  });

  it("gives a deep-equal result when the same event is applied twice", () => {
    const base: ThreadSnapshot = { ...emptyThread(), runs: [run("r1", 1)] };
    const events = [
      { type: "thread.upserted", thread: thread("t1", { title: "x" }) },
      { type: "run.upserted", run: run("r2", 2) },
      { type: "item.upserted", runId: "r1", item: message("a") },
      { type: "request.upserted", request: request("q1") },
    ] as const;
    for (const event of events) {
      const once = applyThreadEvent(base, event);
      expect(once).not.toBeNull();
      if (once) expect(applyThreadEvent(once, event)).toEqual(once);
    }
  });
});
