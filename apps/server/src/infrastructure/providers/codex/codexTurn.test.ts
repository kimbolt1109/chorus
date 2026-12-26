import type { AdapterEvent } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { compactionNotice } from "@/infrastructure/providers/compactionNotice.js";
import { depsStub } from "@tests/support/adapterDepsStub.js";

import { CodexTurn } from "./codexTurn.js";

it("shows one notice when Codex has shortened the conversation", () => {
  const events: AdapterEvent[] = [];
  const turn = new CodexTurn(depsStub(), (event) => events.push(event), "low", "C:/work");
  const item = { type: "contextCompaction", id: "c1", startedAtMs: 1, completedAtMs: null };

  expect(turn.update("item/started", { item })).toBe(true);
  expect(events).toEqual([]);
  expect(turn.update("item/completed", { item: { ...item, completedAtMs: 2 } })).toBe(true);
  turn.settle("completed");

  expect(events).toEqual([{ type: "item.updated", item: compactionNotice("c1") }]);
});

describe("a Codex error during a turn", () => {
  function report(willRetry: boolean) {
    const events: AdapterEvent[] = [];
    const turn = new CodexTurn(depsStub(), (event) => events.push(event), "low", "C:/work");
    const error = { message: "stream disconnected before completion" };
    turn.update("error", { willRetry, error });
    turn.update("error", { willRetry, error });
    return { events, failure: turn.failure };
  }

  it("is one sign of life when Codex tries again by itself", () => {
    expect(report(true)).toEqual({ events: [{ type: "alive" }], failure: undefined });
  });

  it("is the failure of the turn, and no sign of life, when it does not", () => {
    const { events, failure } = report(false);

    expect(events).toEqual([]);
    expect(failure?.message).toContain("stream disconnected");
  });
});
