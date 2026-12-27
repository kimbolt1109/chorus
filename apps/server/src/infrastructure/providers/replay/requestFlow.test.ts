import { describe, expect, it } from "vitest";

import type { AdapterEvent, RuntimeRequest } from "@chorus/core";

import { awaitRequest } from "./requestFlow.js";
import { ItemLedger } from "./itemLedger.js";
import { RequestRegistry } from "./requestRegistry.js";
import { createScheduler } from "./scheduler.js";
import type { StepContext } from "./stepContext.js";

const NOW = "2026-12-06T12:00:00.000Z";

const QUESTION: RuntimeRequest = {
  kind: "question",
  id: "req-1",
  title: "Where should it go?",
  questions: [
    {
      id: "where",
      prompt: "Pick a target",
      choices: ["docs", "src"],
      multiSelect: false,
      allowFreeText: false,
    },
  ],
  openedAt: NOW,
};

function contextWith(signal: AbortSignal, events: AdapterEvent[]): StepContext {
  const emit = (event: AdapterEvent): void => {
    events.push(event);
  };
  let next = 0;
  return {
    profileId: "replay",
    signal,
    cwd: "/unused-by-requests",
    mode: "ask",
    scheduler: createScheduler({ stepDelayMs: 0, speedFactor: 1 }),
    requests: new RequestRegistry(emit),
    remembered: new Set(),
    ledger: new ItemLedger(emit),
    emit,
    newId: () => {
      next += 1;
      return `item-${next}`;
    },
    clock: () => NOW,
  };
}

describe("awaitRequest", () => {
  it("opens nothing and shows no marker when the turn is already interrupted", async () => {
    const controller = new AbortController();
    controller.abort();
    const events: AdapterEvent[] = [];

    const verdict = await awaitRequest(contextWith(controller.signal, events), QUESTION);

    expect(verdict).toEqual({ status: "cancelled" });
    expect(events).toEqual([]);
  });

  it("shows a running marker while the user decides and settles it with the answer", async () => {
    const events: AdapterEvent[] = [];
    const ctx = contextWith(new AbortController().signal, events);

    const pending = awaitRequest(ctx, QUESTION);
    expect(events.map((event) => event.type)).toEqual(["item.updated", "request.opened"]);
    ctx.requests.respond("req-1", { type: "answers", answers: { where: "docs" } });

    await expect(pending).resolves.toEqual({ status: "answered", answers: { where: "docs" } });
    const markers = events.flatMap((event) =>
      event.type === "item.updated" && event.item.type === "request" ? [event.item.status] : [],
    );
    expect(markers).toEqual(["running", "completed"]);
  });
});
