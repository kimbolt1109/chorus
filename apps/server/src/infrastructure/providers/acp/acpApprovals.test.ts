import { ValidationError, type AdapterEvent, type RequestOption } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { ApprovalDesk } from "@/infrastructure/providers/acp/acpApprovals.js";
import type { PermissionRequestParams } from "@/infrastructure/providers/acp/acpMessages.js";
import { genericToolFacts } from "@/infrastructure/providers/acp/acpToolCalls.js";

const OPTIONS: RequestOption[] = [
  { id: "allow", label: "Allow", kind: "allow_once" },
  { id: "deny", label: "Deny", kind: "reject_once" },
];

const PARAMS: PermissionRequestParams = {
  sessionId: "s",
  toolCall: { toolCallId: "t1", kind: "execute", rawInput: { command: "ls" } },
  options: [],
};

function desk() {
  const events: AdapterEvent[] = [];
  let next = 0;
  const instance = new ApprovalDesk({
    emit: (event) => events.push(event),
    newId: () => `req-${(next += 1)}`,
    clock: () => "2026-12-05T20:00:00.000Z",
  });
  const ask = () => instance.ask(PARAMS, OPTIONS, genericToolFacts(PARAMS.toolCall));
  return { instance, events, ask };
}

describe("ApprovalDesk", () => {
  it("publishes request.opened and waits for the answer", () => {
    const { instance, events, ask } = desk();
    void ask();
    expect(instance.isWaiting).toBe(true);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: "request.opened",
      request: { kind: "approval", id: "req-1", subject: "command", detail: "ls" },
    });
  });

  it("answers the agent with the chosen option and resolves the request once", async () => {
    const { instance, events, ask } = desk();
    const outcome = ask();
    instance.answer("req-1", { type: "option", optionId: "allow" });
    expect(await outcome).toEqual({ outcome: "selected", optionId: "allow" });
    expect(events[1]).toEqual({
      type: "request.resolved",
      requestId: "req-1",
      outcome: "answered",
    });
    expect(instance.isWaiting).toBe(false);
  });

  it("rejects an unknown request id and a second answer without touching the first", async () => {
    const { instance, events, ask } = desk();
    const outcome = ask();
    expect(() => instance.answer("nope", { type: "decline" })).toThrow(/is not open/);
    instance.answer("req-1", { type: "decline" });
    expect(() => instance.answer("req-1", { type: "decline" })).toThrow(/already resolved/);
    expect(() => instance.answer("req-1", { type: "decline" })).toThrow(ValidationError);
    expect(await outcome).toEqual({ outcome: "selected", optionId: "deny" });
    expect(events.filter((event) => event.type === "request.resolved")).toHaveLength(1);
  });

  it("keeps the request open when the decision does not fit it", () => {
    const { instance, ask } = desk();
    void ask();
    expect(() => instance.answer("req-1", { type: "option", optionId: "bogus" })).toThrow(
      ValidationError,
    );
    expect(instance.isWaiting).toBe(true);
  });

  it("cancels every open request with the cancelled outcome", async () => {
    const { instance, events, ask } = desk();
    const first = ask();
    const second = ask();
    instance.cancelAll();
    expect(await first).toEqual({ outcome: "cancelled" });
    expect(await second).toEqual({ outcome: "cancelled" });
    expect(events.filter((event) => event.type === "request.resolved")).toEqual([
      { type: "request.resolved", requestId: "req-1", outcome: "cancelled" },
      { type: "request.resolved", requestId: "req-2", outcome: "cancelled" },
    ]);
    instance.cancelAll();
    expect(events).toHaveLength(4);
  });
});
