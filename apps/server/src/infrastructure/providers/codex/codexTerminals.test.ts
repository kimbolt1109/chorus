import { describe, expect, it, vi } from "vitest";

import { CodexItems } from "./codexItems.js";
import { CodexTerminals, stillRunningNotice } from "./codexTerminals.js";

const entry = (itemId: string, processId: string) => ({ itemId, processId, command: itemId });

function runningItems(...ids: string[]): CodexItems {
  const items = new CodexItems(
    () => undefined,
    () => "generated",
  );
  for (const id of ids) {
    items.update("item/started", { item: { id, type: "commandExecution", command: `run ${id}` } });
  }
  return items;
}

describe("CodexTerminals", () => {
  it("reads every page of what runs, and stops when a page brings nothing new", async () => {
    const ask = vi
      .fn()
      .mockResolvedValueOnce({ data: [entry("a", "1")], nextCursor: "2" })
      .mockResolvedValue({ data: [entry("b", "2")], nextCursor: "2" });
    expect([...(await new CodexTerminals(ask).running())]).toEqual([
      ["a", "1"],
      ["b", "2"],
    ]);
    expect(ask.mock.calls).toEqual([
      ["list", {}],
      ["list", { cursor: "2" }],
      ["list", { cursor: "2" }],
    ]);
  });

  it("asks nothing when no command of the turn runs", async () => {
    const ask = vi.fn();
    expect(await new CodexTerminals(ask).stop(runningItems())).toEqual([]);
    expect(ask).not.toHaveBeenCalled();
  });

  it("names only the command whose program was refused an end", async () => {
    const items = runningItems("a", "b", "waits-for-approval");
    const ask = vi.fn(async (method: string, params?: Record<string, unknown>) => {
      if (method === "list") {
        return { data: [entry("a", "1"), entry("b", "2"), entry("earlier", "3")] };
      }
      if (params?.processId === "2") throw new Error("refused");
      items.update("item/completed", {
        item: { id: "a", type: "commandExecution", command: "run a", status: "failed" },
      });
      return { terminated: true };
    });
    expect(await new CodexTerminals(ask, 20).stop(items)).toEqual(["run b"]);
    expect(ask.mock.calls.map(([, params]) => params?.processId)).toEqual([undefined, "1", "2"]);
    expect(items.get("a")).toMatchObject({ status: "interrupted" });
  });
});

describe("stillRunningNotice", () => {
  it("names a few commands, each on one short line", () => {
    expect(stillRunningNotice(["npm run\n  deploy"])).toBe(
      "A stopped command may still be running: npm run deploy. Check it before you restore files.",
    );
    expect(stillRunningNotice(["a", "b", "c", "d", "e"])).toBe(
      "Stopped commands may still be running: a; b; c and 2 more. Check them before you restore files.",
    );
    expect(stillRunningNotice(["x".repeat(200)])).toContain(`: ${"x".repeat(79)}…. Check it`);
  });

  it("names subagents that may go on", () => {
    expect(stillRunningNotice([], 1)).toBe(
      "A stopped subagent may still be working. Check it before you restore files.",
    );
    expect(stillRunningNotice(["a"], 2)).toBe(
      "A stopped command may still be running: a. Stopped subagents may still be working. Check them before you restore files.",
    );
  });
});
