import type { AdapterEvent, TurnItem } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { isSettled, ItemLedger, settleItem } from "./itemLedger.js";

const streaming: TurnItem = {
  type: "assistant_message",
  id: "msg-1",
  status: "running",
  text: "partial",
  streaming: true,
};

const running: TurnItem = {
  type: "command",
  id: "cmd-1",
  status: "running",
  command: "pnpm test",
  outputTruncated: false,
};

describe("isSettled", () => {
  it("treats completed, failed, declined and interrupted as settled", () => {
    for (const status of ["completed", "failed", "declined", "interrupted"] as const) {
      expect(isSettled({ ...running, status })).toBe(true);
    }
  });

  it("treats pending and running as unsettled", () => {
    expect(isSettled(running)).toBe(false);
    expect(isSettled({ ...running, status: "pending" })).toBe(false);
  });
});

describe("settleItem", () => {
  it("stops streaming text and records the interruption", () => {
    expect(settleItem(streaming, "interrupted")).toEqual({
      ...streaming,
      status: "interrupted",
      streaming: false,
    });
  });

  it("records a failure on a non-streaming item", () => {
    expect(settleItem(running, "failed")).toEqual({ ...running, status: "failed" });
  });
});

describe("ItemLedger", () => {
  it("emits each published snapshot as item.updated", () => {
    const events: AdapterEvent[] = [];
    const ledger = new ItemLedger((event) => events.push(event));
    ledger.publish(running);
    ledger.publish({ ...running, status: "completed", exitCode: 0 });

    expect(events).toEqual([
      { type: "item.updated", item: running },
      { type: "item.updated", item: { ...running, status: "completed", exitCode: 0 } },
    ]);
  });

  it("settles only the unsettled items when a turn ends", () => {
    const events: AdapterEvent[] = [];
    const ledger = new ItemLedger((event) => events.push(event));
    ledger.publish(streaming);
    ledger.publish({
      ...running,
      id: "done",
      status: "completed",
      command: "ls",
      outputTruncated: false,
    });
    events.length = 0;

    ledger.settleOpen("interrupted");

    expect(events).toEqual([
      { type: "item.updated", item: { ...streaming, status: "interrupted", streaming: false } },
    ]);
  });
});
