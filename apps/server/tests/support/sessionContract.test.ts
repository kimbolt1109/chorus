import type { AdapterEvent } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { collectEvents, sessionContractViolations } from "./sessionContract.js";

const message = (status: "running" | "completed", streaming: boolean): AdapterEvent => ({
  type: "item.updated",
  item: { id: "m1", type: "assistant_message", status, text: "hi", streaming },
});
const terminal = (status: "completed" | "failed"): AdapterEvent =>
  status === "failed"
    ? {
        type: "turn.terminal",
        status,
        sessionReusable: false,
        failure: { class: "transport_error", message: "crashed", retryable: true },
      }
    : { type: "turn.terminal", status, sessionReusable: true };

describe("sessionContractViolations", () => {
  it("accepts a turn that settles its items and requests", () => {
    const events: AdapterEvent[] = [
      { type: "turn.started" },
      message("running", true),
      {
        type: "request.opened",
        request: {
          kind: "approval",
          id: "r1",
          subject: "command",
          title: "Run ls",
          detail: "ls",
          options: [{ id: "allow", label: "Allow", kind: "allow_once" }],
          openedAt: "2026-12-06T00:00:00.000Z",
        },
      },
      { type: "request.resolved", requestId: "r1", outcome: "answered" },
      message("completed", false),
      terminal("completed"),
    ];
    expect(sessionContractViolations(events, { turns: 1 })).toEqual([]);
  });

  it("reports an item still running and a request still open at the terminal", () => {
    const events: AdapterEvent[] = [
      { type: "turn.started" },
      message("running", true),
      {
        type: "request.opened",
        request: {
          kind: "approval",
          id: "r1",
          subject: "command",
          title: "Run ls",
          detail: "ls",
          options: [{ id: "allow", label: "Allow", kind: "allow_once" }],
          openedAt: "2026-12-06T00:00:00.000Z",
        },
      },
      terminal("completed"),
    ];
    const violations = sessionContractViolations(events, { turns: 1 });
    expect(violations.some((v) => v.includes('request "r1" still open'))).toBe(true);
    expect(violations.some((v) => v.includes('"m1" still running'))).toBe(true);
    expect(violations.some((v) => v.includes("still streaming"))).toBe(true);
  });

  it("reports a missing or duplicated terminal", () => {
    expect(sessionContractViolations([{ type: "turn.started" }], { turns: 1 })).toEqual([
      "expected 1 turn.terminal event(s), saw 0",
    ]);
    expect(
      sessionContractViolations(
        [{ type: "turn.started" }, terminal("completed"), terminal("completed")],
        { turns: 1 },
      ),
    ).toEqual(["expected 1 turn.terminal event(s), saw 2"]);
  });

  it("allows background items to stay open", () => {
    const events: AdapterEvent[] = [
      { type: "turn.started" },
      {
        type: "item.updated",
        item: {
          id: "sub1",
          type: "subagent",
          status: "running",
          name: "explorer",
          description: "scan",
        },
      },
      terminal("completed"),
    ];
    expect(
      sessionContractViolations(events, { turns: 1, backgroundItemIds: new Set(["sub1"]) }),
    ).toEqual([]);
  });
});

describe("collectEvents", () => {
  async function* stream(events: AdapterEvent[], hang: boolean): AsyncGenerator<AdapterEvent> {
    for (const event of events) yield event;
    if (hang) await new Promise(() => undefined);
  }

  it("stops at the first event the predicate accepts", async () => {
    const seen = await collectEvents(
      stream([{ type: "turn.started" }, terminal("completed"), { type: "turn.started" }], false),
      (e) => e.type === "turn.terminal",
      1000,
    );
    expect(seen.map((e) => e.type)).toEqual(["turn.started", "turn.terminal"]);
  });

  it("rejects when the stream hangs past the timeout", async () => {
    await expect(
      collectEvents(stream([{ type: "turn.started" }], true), () => false, 50),
    ).rejects.toThrow("timed out after 50 ms");
  });
});
