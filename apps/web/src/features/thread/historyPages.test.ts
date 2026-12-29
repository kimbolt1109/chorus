import type { RequestState, Run, ThreadItem } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { connectedPages, joinHistory, mergePages, nextPageBefore } from "./historyPages";

function run(ordinal: number, status: Run["status"] = "completed"): Run {
  return {
    id: `run-${ordinal}`,
    threadId: "t1",
    ordinal,
    status,
    input: { text: `turn ${ordinal}`, attachments: [] },
    model: { model: "opus-5.5" },
    mode: "ask",
    checkpointRef: null,
    failure: null,
    tokens: null,
    queuedAt: "2026-12-06T10:00:00.000Z",
    startedAt: null,
    endedAt: null,
  };
}

function reply(ordinal: number, id = "a1", text = `reply ${ordinal}`): ThreadItem {
  return {
    runId: `run-${ordinal}`,
    item: { id, type: "assistant_message", status: "completed", text, streaming: false },
  };
}

function range(from: number, to: number) {
  const ordinals = Array.from({ length: to - from + 1 }, (_, index) => from + index);
  return {
    runs: ordinals.map((ordinal) => run(ordinal)),
    items: ordinals.map((ordinal) => reply(ordinal)),
    requests: [] as RequestState[],
    hasOlder: from > 1,
  };
}

const ordinals = (part: { runs: readonly Run[] }) => part.runs.map(({ ordinal }) => ordinal);

describe("connectedPages", () => {
  const pages = mergePages(null, range(1, 20), 21);

  it("keeps pages that reach up to the live window", () => {
    expect(connectedPages(pages, range(21, 30))).toBe(pages);
  });

  it("drops pages when a new snapshot starts later, so nothing goes missing in silence", () => {
    expect(connectedPages(pages, range(51, 60))).toBeNull();
  });

  it("drops pages when a new snapshot of the same turns holds fewer of them", () => {
    expect(connectedPages(pages, range(28, 30))).toBeNull();
  });

  it("keeps pages when a new snapshot reaches further back than the last one", () => {
    expect(connectedPages(pages, range(11, 30))).toBe(pages);
  });

  it("keeps pages across a turn the server could not read", () => {
    const loaded = mergePages(null, { ...range(1, 20), runs: range(1, 19).runs }, 21);
    expect(connectedPages(loaded, range(21, 30))).toBe(loaded);
  });
});

describe("nextPageBefore", () => {
  it("asks for what comes before the live window, then before the oldest page", () => {
    const live = range(41, 50);
    expect(nextPageBefore(null, live)).toBe(41);
    expect(nextPageBefore(mergePages(null, range(21, 40), 41), live)).toBe(21);
  });

  it("does not skip the turns between a far older running turn and the live window", () => {
    const live = range(21, 30);
    expect(nextPageBefore(null, { runs: [run(15, "running"), ...live.runs] })).toBe(21);
  });

  it("stays valid for a thread without turns", () => {
    expect(nextPageBefore(null, { runs: [] })).toBe(1);
  });
});

describe("joinHistory", () => {
  it("puts earlier pages in front of the live window", () => {
    const older = mergePages(mergePages(null, range(5, 6), 7), range(3, 4), 5);
    expect(ordinals(joinHistory(older, range(7, 8)))).toEqual([3, 4, 5, 6, 7, 8]);
  });

  it("shows a turn that both parts hold once, with the newest text of each item", () => {
    const older = mergePages(null, range(1, 3), 4);
    const live = {
      ...range(3, 4),
      items: [reply(3, "a1", "corrected"), reply(3, "a2", "added"), reply(4)],
    };
    const joined = joinHistory(older, live);

    expect(ordinals(joined)).toEqual([1, 2, 3, 4]);
    expect(
      joined.items.flatMap(({ runId, item }) =>
        runId === "run-3" && item.type === "assistant_message" ? [item.text] : [],
      ),
    ).toEqual(["corrected", "added"]);
  });

  it("is the live window itself when no page is loaded", () => {
    const live = range(1, 3);
    expect(joinHistory(null, live)).toBe(live);
  });
});
