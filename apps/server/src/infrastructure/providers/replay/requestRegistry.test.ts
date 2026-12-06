import { ValidationError, type AdapterEvent, type RuntimeRequest } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { RequestRegistry } from "./requestRegistry.js";
import { APPROVAL_OPTIONS } from "./requestFlow.js";

const REQUEST: RuntimeRequest = {
  kind: "approval",
  id: "req-1",
  subject: "command",
  title: "Run a command",
  detail: "pnpm test",
  options: [...APPROVAL_OPTIONS],
  openedAt: "2026-12-06T12:00:00.000Z",
};

function setup(): { registry: RequestRegistry; events: AdapterEvent[] } {
  const events: AdapterEvent[] = [];
  return { registry: new RequestRegistry((event) => events.push(event)), events };
}

describe("RequestRegistry.open", () => {
  it("emits request.opened and waits for a decision", async () => {
    const { registry, events } = setup();
    const verdict = registry.open(REQUEST, new AbortController().signal);

    expect(events).toEqual([{ type: "request.opened", request: REQUEST }]);
    registry.respond("req-1", { type: "option", optionId: "allow_once" });
    await expect(verdict).resolves.toEqual({ status: "allowed", remember: false });
  });

  it("cancels the request and emits request.resolved when the signal aborts", async () => {
    const { registry, events } = setup();
    const controller = new AbortController();
    const verdict = registry.open(REQUEST, controller.signal);
    controller.abort();

    await expect(verdict).resolves.toEqual({ status: "cancelled" });
    expect(events.at(-1)).toEqual({
      type: "request.resolved",
      requestId: "req-1",
      outcome: "cancelled",
    });
  });

  it("resolves as cancelled without opening anything when the signal already aborted", async () => {
    const { registry, events } = setup();
    const controller = new AbortController();
    controller.abort();

    await expect(registry.open(REQUEST, controller.signal)).resolves.toEqual({
      status: "cancelled",
    });
    expect(events).toEqual([]);
  });
});

describe("RequestRegistry.respond", () => {
  it("emits request.resolved answered once a decision fits", () => {
    const { registry, events } = setup();
    void registry.open(REQUEST, new AbortController().signal);
    registry.respond("req-1", { type: "option", optionId: "reject_once" });

    expect(events.at(-1)).toEqual({
      type: "request.resolved",
      requestId: "req-1",
      outcome: "answered",
    });
  });

  it("refuses an unknown or already resolved request", () => {
    const { registry } = setup();
    void registry.open(REQUEST, new AbortController().signal);
    registry.respond("req-1", { type: "decline" });

    expect(() => registry.respond("req-1", { type: "decline" })).toThrow(ValidationError);
    expect(() => registry.respond("missing", { type: "decline" })).toThrow(ValidationError);
  });

  it("keeps the request open when the decision does not fit it", () => {
    const { registry, events } = setup();
    void registry.open(REQUEST, new AbortController().signal);

    expect(() => registry.respond("req-1", { type: "answers", answers: {} })).toThrow(
      ValidationError,
    );
    expect(events.map((event) => event.type)).toEqual(["request.opened"]);
    registry.respond("req-1", { type: "decline" });
    expect(events.map((event) => event.type)).toEqual(["request.opened", "request.resolved"]);
  });
});

describe("RequestRegistry.cancelAll", () => {
  it("cancels every open request once", () => {
    const { registry, events } = setup();
    void registry.open(REQUEST, new AbortController().signal);
    registry.cancelAll();
    registry.cancelAll();

    expect(events.filter((event) => event.type === "request.resolved")).toEqual([
      { type: "request.resolved", requestId: "req-1", outcome: "cancelled" },
    ]);
  });
});
