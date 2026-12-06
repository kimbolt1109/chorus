import { describe, expect, it, vi } from "vitest";

import { assertContract, input, items, replay, start, watch } from "./codexReplay.js";

vi.setConfig({ testTimeout: 20_000, hookTimeout: 20_000 });

function holdReply(id: number) {
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {
    release,
    beforeInbound: (line: string) => (line.startsWith(`{"id":${id},`) ? released : undefined),
  };
}

describe("Codex turn lifecycle", () => {
  it("publishes quota and settings before a rejected start without publishing the buffered turn", async () => {
    const reply = holdReply(3);
    const run = replay("rejected-start", { beforeInbound: reply.beforeInbound });
    const session = await run.open();
    const events = watch(session);
    const rejected = expect(start(session, "reject")).rejects.toMatchObject({
      code: "provider",
      message: "Invalid model",
    });
    try {
      expect((await events.until("quota.updated"))[0]?.usage).toMatchObject({
        source: "live-event",
        windows: [
          { id: "five_hour", usedPercent: 100 },
          { id: "weekly", usedPercent: 49 },
        ],
      });
      expect((await events.until("session.updated", 3))[2]).toMatchObject({
        status: "ready",
        model: "unaccepted-model",
      });
    } finally {
      reply.release();
      await rejected;
    }
    await start(session, "retry");
    await events.until("turn.terminal");
    await session.close();
    const seen = await events.done;
    expect(seen.filter((event) => event.type === "turn.started")).toEqual([
      { type: "turn.started", nativeTurnId: "turn-4" },
    ]);
    expect(
      seen.some((event) =>
        ["item.updated", "request.opened", "request.resolved"].includes(event.type),
      ),
    ).toBe(false);
    expect(run.logger.warn).toHaveBeenCalledWith(
      "Codex is using a different reasoning effort than requested",
      { requestedEffort: "low", effectiveEffort: "max" },
    );
    assertContract(seen, 1);
    await run.assertExit([0]);
  });

  it("reports the start timeout on the retired session without emitting a turn", async () => {
    const run = replay("start-timeout", { timeouts: { requestTimeoutMs: 400 } });
    const session = await run.open();
    const events = watch(session);
    await expect(start(session)).rejects.toMatchObject({
      code: "provider",
      failure: {
        class: "transport_error",
        message: expect.stringContaining("request turn/start timed out after 400 ms"),
      },
    });
    const seen = await events.done;
    expect(seen.map((event) => event.type)).toEqual([
      "session.updated",
      "session.updated",
      "session.updated",
    ]);
    expect(seen.at(-1)).toMatchObject({
      type: "session.updated",
      status: "error",
      detail: expect.stringContaining("request turn/start timed out after 400 ms"),
    });
    expect(JSON.stringify(seen)).toContain("waiting for turn start");
    expect(JSON.stringify(seen)).not.toContain("synthetic-stderr-value");
    await session.close();
    assertContract(seen, 0);
    await run.assertExit([0]);
  });

  it("keeps the request timeout and stderr in the terminal of an accepted turn", async () => {
    const run = replay("steer-timeout", { timeouts: { requestTimeoutMs: 400 } });
    const session = await run.open();
    const events = watch(session);
    await start(session);
    await expect(session.steer(input("continue"))).rejects.toMatchObject({
      code: "provider",
      message: expect.stringContaining("request turn/steer timed out after 400 ms"),
    });
    const seen = await events.done;
    expect(seen).toContainEqual(
      expect.objectContaining({
        type: "turn.terminal",
        status: "failed",
        sessionReusable: false,
        failure: expect.objectContaining({
          class: "transport_error",
          message: expect.stringMatching(
            /request turn\/steer timed out after 400 ms[\s\S]+waiting for steer/,
          ),
        }),
      }),
    );
    assertContract(seen, 1);
    await session.close();
    await run.assertExit([0]);
  });

  it.each([
    { fixture: "interrupt-no-active", timeout: undefined },
    { fixture: "interrupt-missed-completion", timeout: 25 },
  ])("settles a turn on $fixture and ignores a late terminal", async ({ fixture, timeout }) => {
    const run = replay(fixture, { timeouts: { interruptCompletionTimeoutMs: timeout } });
    const session = await run.open();
    const events = watch(session);
    await start(session);
    await events.until("item.updated");
    await session.interrupt();
    expect((await events.until("turn.terminal"))[0]).toMatchObject({
      status: "interrupted",
      sessionReusable: true,
    });
    await start(session, "retry");
    expect((await events.until("turn.terminal", 2))[1]).toMatchObject({ status: "completed" });
    await session.close();
    const seen = await events.done;
    expect(items(seen)).toContainEqual(
      expect.objectContaining({
        type: "assistant_message",
        status: "interrupted",
        streaming: false,
        text: "in progress",
      }),
    );
    assertContract(seen, 2);
    await run.assertExit([0]);
  });

  it("preserves a finalizing usage-limit failure when the interrupt finds no active turn", async () => {
    const quotaReply = holdReply(5);
    const run = replay("interrupt-finalizing", { beforeInbound: quotaReply.beforeInbound });
    const session = await run.open();
    const events = watch(session);
    await start(session);
    try {
      await session.interrupt();
    } finally {
      quotaReply.release();
    }
    expect((await events.until("turn.terminal"))[0]).toMatchObject({
      status: "failed",
      failure: { class: "usage_limit", resetsAt: "2026-12-05T17:28:47.000Z" },
      sessionReusable: true,
    });
    await session.close();
    assertContract(await events.done, 1);
    await run.assertExit([0]);
  });

  it("publishes the effective model and warns if Codex keeps a different effort", async () => {
    const run = replay("effective-settings");
    const session = await run.open();
    const events = watch(session);
    await session.setModel({ model: "gpt-6.2-sol", effort: "high" });
    await start(session);
    await events.until("turn.terminal");
    await session.close();
    const seen = await events.done;
    expect(seen).toContainEqual(
      expect.objectContaining({
        type: "session.updated",
        status: "running",
        model: "gpt-6.1-sol",
      }),
    );
    expect(run.logger.warn).toHaveBeenCalledWith(
      "Codex is using a different reasoning effort than requested",
      {
        requestedEffort: "high",
        effectiveEffort: "low",
      },
    );
    assertContract(seen, 1);
    await run.assertExit([0]);
  });

  it("interrupts native streaming and keeps the settled partial text", async () => {
    const run = replay("06-interrupt-streaming");
    const session = await run.open();
    const events = watch(session);
    await start(session, "Count from 1 to 400, one number per line. No tools, no commentary.");
    await events.until("item.updated", 2);
    await session.interrupt();
    expect((await events.until("turn.terminal"))[0]).toMatchObject({
      status: "interrupted",
      sessionReusable: true,
    });
    await session.close();
    const seen = await events.done;
    expect(items(seen)).toContainEqual(
      expect.objectContaining({
        type: "assistant_message",
        text: expect.stringContaining("1"),
        streaming: false,
        status: "interrupted",
      }),
    );
    assertContract(seen, 1);
    await run.assertExit([0]);
  });

  it("fails a killed turn and rejects the in-flight steer with redacted stderr", async () => {
    const run = replay("09-killed-turn");
    const session = await run.open();
    const events = watch(session);
    await start(session);
    await expect(session.steer(input("continue"))).rejects.toMatchObject({
      code: "provider",
      failure: { class: "transport_error" },
    });
    const seen = await events.done;
    expect(seen).toContainEqual(
      expect.objectContaining({ type: "session.updated", status: "error" }),
    );
    expect(seen).toContainEqual(
      expect.objectContaining({
        type: "turn.terminal",
        status: "failed",
        sessionReusable: false,
        failure: expect.objectContaining({
          class: "transport_error",
          message: expect.stringContaining("fatal transport failure"),
        }),
      }),
    );
    expect(JSON.stringify(seen)).not.toContain("sensitive-stderr");
    await session.close();
    assertContract(seen, 1);
    await run.assertExit([143]);
  });

  it("closes a running turn, ends its events and permits concurrent close calls", async () => {
    const run = replay("close-running-turn");
    const session = await run.open();
    const events = watch(session);
    await start(session);
    await events.until("item.updated");
    await Promise.all([session.close(), session.close()]);
    const seen = await events.done;
    expect(seen).toContainEqual(
      expect.objectContaining({
        type: "turn.terminal",
        status: "interrupted",
        sessionReusable: false,
      }),
    );
    expect(seen.at(-1)).toMatchObject({ type: "session.updated", status: "stopped" });
    assertContract(seen, 1);
    await run.assertExit([0]);
  });
});
