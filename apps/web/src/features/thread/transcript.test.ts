import type { Run, ThreadItem, ThreadSnapshot, TurnItem } from "@chorus/core";
import { describe, expect, it } from "vitest";

import {
  childrenOf,
  countQuietTools,
  diffStat,
  groupByRun,
  reuseGroups,
  topLevel,
} from "./transcript";

let seq = 0;

function aRun(id: string, ordinal: number, status: Run["status"] = "completed"): Run {
  return {
    id,
    threadId: "t1",
    ordinal,
    status,
    input: { text: "do " + id, attachments: [] },
    model: { model: "m" },
    mode: "ask",
    checkpointRef: null,
    failure: null,
    tokens: null,
    queuedAt: "2026-12-06T10:00:00.000Z",
    startedAt: "2026-12-06T10:00:01.000Z",
    endedAt: status === "completed" ? "2026-12-06T10:00:02.000Z" : null,
  };
}

function anItem(runId: string, patch: Partial<TurnItem> = {}): ThreadItem {
  seq += 1;
  const item: TurnItem = {
    id: `i${seq}`,
    status: "completed",
    type: "assistant_message",
    text: "hello",
    streaming: false,
    ...patch,
  } as TurnItem;
  return { runId, item };
}

function aSnapshot(runs: Run[], items: ThreadItem[]): ThreadSnapshot {
  return {
    thread: {
      id: "t1",
      projectId: "p1",
      title: "Thread",
      profileId: "replay",
      model: { model: "m" },
      mode: "ask",
      status: "idle",
      worktree: null,
      nativeSessionId: null,
      parent: null,
      team: null,
      archived: false,
      pinned: false,
      scratch: false,
      scratchDir: null,
      lifecycle: "active",
      snoozedUntil: null,
      autoSettle: "default",
      sortOrder: 0,
      linkedPr: null,
      queuedCount: 0,
      tokens: null,
      lastError: null,
      lastRunId: null,
      createdAt: "2026-12-06T10:00:00.000Z",
      updatedAt: "2026-12-06T10:00:00.000Z",
    },
    runs,
    items,
    requests: [],
    hasOlder: false,
  };
}

describe("transcript grouping", () => {
  it("groups items under their run and keeps runs in ordinal order", () => {
    const run1 = aRun("r1", 1);
    const run2 = aRun("r2", 2);
    const snapshot = aSnapshot([run2, run1], [anItem("r2"), anItem("r1"), anItem("r2")]);

    const groups = groupByRun(snapshot);

    expect(groups.map((group) => group.run.id)).toEqual(["r1", "r2"]);
    expect(groups[0]?.items.map((entry) => entry.runId)).toEqual(["r1"]);
    expect(groups[1]?.items).toHaveLength(2);
  });

  it("keeps a run that produced no items yet", () => {
    const groups = groupByRun(aSnapshot([aRun("r1", 1, "running")], []));

    expect(groups).toHaveLength(1);
    expect(groups[0]?.items).toEqual([]);
  });

  it("keeps the group of every run in which nothing changed", () => {
    const runs = [aRun("r1", 1), aRun("r2", 2), aRun("r3", 3)];
    const items = [anItem("r1"), anItem("r2"), anItem("r3")];
    const before = groupByRun(aSnapshot(runs, items));
    const grown = [...items, anItem("r2")];
    const after = reuseGroups(
      before,
      groupByRun(aSnapshot([runs[0]!, runs[1]!, aRun("r3", 3)], grown)),
    );

    expect(after[0]).toBe(before[0]);
    expect(after[1]).not.toBe(before[1]);
    expect(after[1]?.items).toHaveLength(2);
    expect(after[1]?.requests).toBe(before[1]?.requests);
    expect(after[2]).not.toBe(before[2]);
    expect(after[2]?.items).toBe(before[2]?.items);
  });

  it("separates top-level items from children nested under a parent", () => {
    const parent = anItem("r1", { id: "p", type: "subagent", name: "s", description: "d" });
    const child = anItem("r1", { parentItemId: "p" });

    expect(topLevel([parent, child])).toEqual([parent]);
    expect(childrenOf([parent, child], parent.item)).toEqual([child]);
  });

  it("counts only completed tool rows as quiet tools", () => {
    const done = anItem("r1", { type: "tool_call", toolName: "Read", kind: "read", title: "t" });
    const running = anItem("r1", {
      type: "tool_call",
      toolName: "Read",
      kind: "read",
      title: "t",
      status: "running",
    });
    const message = anItem("r1");

    expect(countQuietTools([done, running, message])).toBe(1);
  });

  it("counts added and removed lines but not file headers", () => {
    const diff = ["--- a/x.ts", "+++ b/x.ts", "+one", "+two", "-old", " ctx"].join("\n");

    expect(diffStat(diff)).toEqual({ added: 2, removed: 1 });
  });

  it("returns zero for an empty diff", () => {
    expect(diffStat("")).toEqual({ added: 0, removed: 0 });
  });
});
