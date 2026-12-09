import { TimerRpc } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { createDemoData } from "./demoData";
import { demoTimersCall } from "./demoTimers";

const HOUR = 3_600_000;

function freshShell() {
  return createDemoData().shell;
}

function listOf(shell: ReturnType<typeof freshShell>) {
  return TimerRpc["timers.list"][1].parse(demoTimersCall("timers.list", {}, shell)).timers;
}

describe("demoTimersCall", () => {
  it("answers the list and the targets with schema-valid data in every state", () => {
    const shell = freshShell();
    const timers = listOf(shell);
    expect(new Set(timers.map((timer) => timer.state))).toEqual(
      new Set(["scheduled", "sent", "partial", "cancelled", "failed"]),
    );
    const { targets } = TimerRpc["timers.targets"][1].parse(
      demoTimersCall("timers.targets", {}, shell),
    );
    expect(new Set(targets.map((target) => target.kind))).toEqual(
      new Set(["thread", "team", "chorus_terminal", "orca_terminal", "console"]),
    );
    expect(targets.some((target) => !target.connected)).toBe(true);
  });

  it("does not answer other methods", () => {
    expect(demoTimersCall("usage.history", {}, freshShell())).toBeUndefined();
  });

  it("creates a timer that fires after its delay and lists it", () => {
    const shell = freshShell();
    const before = Date.now();
    const created = TimerRpc["timers.create"][1].parse(
      demoTimersCall(
        "timers.create",
        {
          message: "hello",
          targets: ["thread:backpressure"],
          trigger: { type: "in", delayMs: HOUR },
        },
        shell,
      ),
    );
    expect(created.state).toBe("scheduled");
    expect(Date.parse(created.fireAt ?? "")).toBeGreaterThanOrEqual(before + HOUR);
    expect(listOf(shell).map((timer) => timer.id)).toContain(created.id);
  });

  it("cancels one timer and then all that are left", () => {
    const shell = freshShell();
    const scheduled = listOf(shell).filter((timer) => timer.state === "scheduled");
    const first = scheduled[0];
    const cancelled = TimerRpc["timers.cancel"][1].parse(
      demoTimersCall("timers.cancel", { id: first?.id }, shell),
    );
    expect(cancelled.state).toBe("cancelled");
    expect(demoTimersCall("timers.cancelAll", {}, shell)).toEqual({
      cancelled: scheduled.length - 1,
    });
    expect(listOf(shell).filter((timer) => timer.state === "scheduled")).toHaveLength(0);
  });

  it("retries only the targets that failed", () => {
    const shell = freshShell();
    const partial = listOf(shell).find((timer) => timer.state === "partial");
    const retried = TimerRpc["timers.retry"][1].parse(
      demoTimersCall("timers.retry", { id: partial?.id }, shell),
    );
    const sent = partial?.deliveries.filter((entry) => entry.status === "sent") ?? [];
    expect(
      retried.deliveries.filter((entry) => entry.status === "sent").length,
    ).toBeGreaterThanOrEqual(sent.length);
  });

  it("keeps each demo socket's timers apart", () => {
    const one = freshShell();
    const two = freshShell();
    demoTimersCall("timers.cancelAll", {}, one);
    expect(listOf(two).some((timer) => timer.state === "scheduled")).toBe(true);
  });

  it("reports a send to a target that is not connected as failed", () => {
    const sent = TimerRpc["timers.sendNow"][1].parse(
      demoTimersCall(
        "timers.sendNow",
        { message: "hi", targets: ["thread:replay-harness"] },
        freshShell(),
      ),
    );
    expect(sent.state).toBe("failed");
    expect(sent.deliveries[0]?.error).toBe("Not connected");
  });
});
