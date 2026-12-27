import { ValidationError } from "@chorus/core";
import { describe, expect, it, vi } from "vitest";

import {
  TimerDeliveryRouter,
  chorusTargetHandle,
  mergeDeliveries,
  parseTargetHandle,
  summarizeDeliveries,
} from "./timerDelivery.js";

function makeRouter() {
  const threads = { send: vi.fn().mockResolvedValue({ runId: "run-1" }) };
  const teams = { post: vi.fn().mockResolvedValue({ ok: true as const }) };
  const terminals = { input: vi.fn().mockReturnValue({ ok: true as const }) };
  const consoles = { sendMessage: vi.fn().mockResolvedValue(undefined) };
  const router = new TimerDeliveryRouter({ threads, teams, terminals, consoles });
  return { router, threads, teams, terminals, consoles };
}

describe("parseTargetHandle", () => {
  it("reads the kind and id of a Chorus target handle", () => {
    expect(parseTargetHandle("thread:t-1")).toEqual({ kind: "thread", id: "t-1" });
    expect(parseTargetHandle("team:run-9")).toEqual({ kind: "team", id: "run-9" });
    expect(parseTargetHandle("chorus_terminal:term-3")).toEqual({
      kind: "chorus_terminal",
      id: "term-3",
    });
  });

  it("keeps a console handle and an Orca handle exactly as given", () => {
    expect(parseTargetHandle("universal:4242")).toEqual({
      kind: "console",
      handle: "universal:4242",
    });
    expect(parseTargetHandle("term_abc123")).toEqual({
      kind: "orca_terminal",
      handle: "term_abc123",
    });
  });

  it("round-trips the handle a target is listed under", () => {
    expect(parseTargetHandle(chorusTargetHandle("thread", "t-1"))).toEqual({
      kind: "thread",
      id: "t-1",
    });
  });

  it("rejects an empty handle and a Chorus kind without an id", () => {
    expect(() => parseTargetHandle("  ")).toThrow(ValidationError);
    expect(() => parseTargetHandle("thread:")).toThrow(ValidationError);
    expect(() => parseTargetHandle("team:")).toThrow(ValidationError);
  });
});

describe("TimerDeliveryRouter", () => {
  it("sends text to a thread as a normal queued turn in the owner's own words", async () => {
    const { router, threads } = makeRouter();

    await router.deliver({ kind: "thread", id: "t-1" }, "continue please");

    expect(threads.send).toHaveBeenCalledWith(
      { threadId: "t-1", text: "continue please", attachments: [], delivery: "queue" },
      { fromOwner: true },
    );
  });

  it("posts text to everyone on a team run's board", async () => {
    const { router, teams } = makeRouter();

    await router.deliver({ kind: "team", id: "run-9" }, "status?");

    expect(teams.post).toHaveBeenCalledWith({ runId: "run-9", to: "all", text: "status?" });
  });

  it("types into a Chorus terminal with a carriage return appended", async () => {
    const { router, terminals } = makeRouter();

    await router.deliver({ kind: "chorus_terminal", id: "term-3" }, "npm test");

    expect(terminals.input).toHaveBeenCalledWith({ terminalId: "term-3", data: "npm test\r" });
  });

  it.each([
    { kind: "orca_terminal" as const, handle: "term_abc123" },
    { kind: "console" as const, handle: "universal:4242" },
  ])("hands a $kind to the composite terminal adapter", async (target) => {
    const { router, consoles, threads } = makeRouter();

    await router.deliver(target, "hello");

    expect(consoles.sendMessage).toHaveBeenCalledWith(target.handle, "hello");
    expect(threads.send).not.toHaveBeenCalled();
  });

  it("routes a handle string by its kind", async () => {
    const { router, threads, consoles } = makeRouter();

    await router.sendMessage("thread:t-2", "hi");
    await router.sendMessage("universal:7", "hi");

    expect(threads.send).toHaveBeenCalledTimes(1);
    expect(consoles.sendMessage).toHaveBeenCalledWith("universal:7", "hi");
  });

  it("gives each target its own result and lets one failure leave the rest sent", async () => {
    const { router, threads, consoles } = makeRouter();
    consoles.sendMessage.mockRejectedValue(new Error("console went away"));

    const results = await router.deliverEach(["thread:t-1", "universal:7"], "go");

    expect(threads.send).toHaveBeenCalledTimes(1);
    expect(results).toEqual([
      { handle: "thread:t-1", status: "sent", error: null },
      { handle: "universal:7", status: "failed", error: "console went away" },
    ]);
  });

  it("records a malformed Chorus handle as a failed target instead of throwing", async () => {
    const { router } = makeRouter();

    const results = await router.deliverEach(["thread:"], "go");

    expect(results).toEqual([
      {
        handle: "thread:",
        status: "failed",
        error: 'timer target "thread:" has no id after "thread:"',
      },
    ]);
  });
});

describe("summarizeDeliveries", () => {
  const sent = { handle: "a", status: "sent" as const, error: null };
  const failed = { handle: "b", status: "failed" as const, error: "no such terminal" };

  it("is sent when every target was reached", () => {
    expect(summarizeDeliveries([sent, { ...sent, handle: "c" }])).toEqual({
      state: "sent",
      error: null,
    });
  });

  it("is partial when some targets failed, and names each failure", () => {
    expect(summarizeDeliveries([sent, failed])).toEqual({
      state: "partial",
      error: "b: no such terminal",
    });
  });

  it("is failed when every target failed", () => {
    expect(summarizeDeliveries([failed, { ...failed, handle: "d", error: null }])).toEqual({
      state: "failed",
      error: "b: no such terminal; d: unknown error",
    });
  });
});

describe("mergeDeliveries", () => {
  it("replaces the result of a retried target and keeps the others in target order", () => {
    const prior = [
      { handle: "a", status: "sent" as const, error: null },
      { handle: "b", status: "failed" as const, error: "down" },
    ];
    const fresh = [{ handle: "b", status: "sent" as const, error: null }];

    expect(mergeDeliveries(["a", "b"], prior, fresh)).toEqual([
      { handle: "a", status: "sent", error: null },
      { handle: "b", status: "sent", error: null },
    ]);
  });
});
