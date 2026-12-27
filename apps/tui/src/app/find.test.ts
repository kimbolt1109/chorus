import type { ThreadSnapshot, TurnItem } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { findInTranscript } from "./find.js";

function thread(...items: TurnItem[]): ThreadSnapshot {
  return {
    thread: { id: "t1" } as ThreadSnapshot["thread"],
    runs: [],
    items: items.map((item) => ({ runId: "r1", item })),
    requests: [],
    hasOlder: false,
  };
}

const message = (text: string, streaming: boolean): TurnItem => ({
  id: "m1",
  type: "assistant_message",
  status: streaming ? "running" : "completed",
  text,
  streaming,
});

describe("findInTranscript", () => {
  it("finds the lines that hold the words, whatever their case", () => {
    const hits = findInTranscript(thread(message("First line\nThe Second line", false)), "second");
    expect(hits).toEqual([{ label: "assistant_message", text: "The Second line", itemId: "m1" }]);
  });

  it("finds words of a reply that is still being written and only partly saved", () => {
    const snapshot = thread(message("The plan", true));
    expect(findInTranscript(snapshot, "steps")).toEqual([]);
    expect(findInTranscript(snapshot, "steps", { m1: "The plan has two steps" })).toHaveLength(1);
  });
});
