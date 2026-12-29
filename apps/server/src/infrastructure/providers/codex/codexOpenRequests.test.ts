import type { AdapterEvent } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { CodexOpenRequests } from "./codexOpenRequests.js";

const COMMAND = "item/commandExecution/requestApproval";

function setUp(isHelper = false) {
  const events: AdapterEvent[] = [];
  let ids = 0;
  const deps = { newId: () => `request-${(ids += 1)}`, clock: () => "2026-12-05T17:00:00.000Z" };
  const requests = new CodexOpenRequests(deps, (event) => events.push(event), isHelper);
  const ask = (nativeId: number) =>
    requests.ask(COMMAND, { command: "npm test", reason: "To test" }, nativeId, {});
  return { ask, events, requests };
}

describe("CodexOpenRequests", () => {
  it("hands the owner's answer to the request that it is for, once", async () => {
    const { ask, events, requests } = setUp();
    const first = ask(0);
    const second = ask(1);
    requests.answer("request-2", { type: "option", optionId: "accept" });
    await expect(second).resolves.toEqual({ decision: "accept" });
    expect(() => requests.answer("request-2", { type: "decline" })).toThrow("not open");
    expect([requests.has("request-1"), requests.has("request-2")]).toEqual([true, false]);
    requests.cancelAll();
    await expect(first).rejects.toMatchObject({ code: -32800 });
    expect(events.slice(2)).toEqual([
      { type: "request.resolved", requestId: "request-2", outcome: "answered" },
      { type: "request.resolved", requestId: "request-1", outcome: "cancelled" },
    ]);
  });

  it("keeps a request open when the answer is none that Codex offered", () => {
    const { ask, requests } = setUp();
    void ask(0);
    expect(() => requests.answer("request-1", { type: "option", optionId: "no" })).toThrow(
      "did not offer",
    );
    expect(requests.has("request-1")).toBe(true);
  });

  it("drops only the request that Codex took back", async () => {
    const { ask, requests } = setUp();
    void ask(0);
    const second = ask(1);
    requests.drop(1);
    await expect(second).rejects.toMatchObject({ code: -32800 });
    expect([requests.has("request-1"), requests.has("request-2")]).toEqual([true, false]);
  });

  it("says when it is a helper that asks", () => {
    const { ask, events } = setUp(true);
    void ask(0);
    expect(events).toMatchObject([{ request: { title: "A helper asks: Run command" } }]);
  });

  it("shows nothing for a request it does not know", () => {
    const { events, requests } = setUp();
    expect(() => requests.ask("item/other", {}, 0, {})).toThrow("does not handle");
    expect(events).toEqual([]);
  });
});
