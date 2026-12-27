import type { AdapterEvent } from "@chorus/core";
import { describe, expect, it, vi } from "vitest";

import { assertContract, holdLine, items, replay, start, watch } from "./codexReplay.js";

vi.setConfig({ testTimeout: 20_000, hookTimeout: 20_000 });

const command = (events: readonly AdapterEvent[], id: string) =>
  items(events).findLast((item) => item.id === id);
const counts = (events: readonly AdapterEvent[]) =>
  events.flatMap((event) =>
    event.type === "background.updated" ? [[event.pendingCount, event.agentCount]] : [],
  );
const terminalAt = (events: readonly AdapterEvent[]) =>
  events.findIndex(({ type }) => type === "turn.terminal");

describe("Codex programs that outlive their turn", () => {
  it("stay running, end with what they did, and stop when asked between turns", async () => {
    const run = replay("background-programs");
    const session = await run.open();
    expect(session.capabilities.hasBackgroundWork).toBe(true);
    const events = watch(session);
    await start(session);
    await events.until("turn.terminal");
    await start(session, "retry");
    await events.until("turn.terminal", 2);
    await session.interrupt();
    await session.close();
    const seen = await events.done;

    const end = terminalAt(seen);
    const during = seen.slice(0, end);
    expect(command(during, "dev")).toMatchObject({ status: "running" });
    expect(command(during, "job")).toMatchObject({ status: "running" });
    // They are no agents: a team must not wait for a dev server to report.
    expect(counts(during)).toEqual([[2, 0]]);

    const second = seen.slice(end + 1, terminalAt(seen.slice(end + 1)) + end + 1);
    expect(command(second, "job")).toMatchObject({
      status: "completed",
      exitCode: 0,
      outputPreview: "deployed",
    });
    expect(counts(second)).toEqual([[1, 0]]);
    // Its output would pass for a sign of life of the later turn.
    expect(second.some(({ type }) => type === "output.delta")).toBe(false);

    expect(command(seen, "dev")).toMatchObject({
      status: "interrupted",
      outputPreview: "GET / 200\nready",
    });
    expect(counts(seen).at(-1)).toEqual([0, 0]);
    assertContract(seen, 2, ["dev", "job"]);
    await run.assertExit([0]);
  });

  it.each([
    { reason: "Codex lists none", fixture: "background-unlisted" },
    { reason: "this Codex cannot say what runs", fixture: "background-list-refused" },
  ])("are over with their turn when $reason", async ({ fixture }) => {
    const run = replay(fixture);
    const session = await run.open();
    const events = watch(session);
    await start(session);
    await events.until("turn.terminal");
    await session.close();
    const seen = await events.done;
    expect(command(seen, "job")).toMatchObject({ status: "completed" });
    expect(counts(seen)).toEqual([]);
    assertContract(seen, 1);
    await run.assertExit([0]);
  });

  it("go on after a turn that failed", async () => {
    const run = replay("background-failed-turn");
    const session = await run.open();
    const events = watch(session);
    await start(session);
    await events.until("turn.terminal");
    await session.close();
    const seen = await events.done;
    const during = seen.slice(0, terminalAt(seen) + 1);
    expect(during.at(-1)).toMatchObject({ status: "failed", sessionReusable: true });
    expect(command(during, "dev")).toMatchObject({ status: "running" });
    expect(counts(during)).toEqual([[1, 0]]);
    await run.assertExit([0]);
  });

  it("go on when a Stop is meant for a turn, which then ended by itself", async () => {
    const run = replay("background-failed-turn");
    const session = await run.open();
    const events = watch(session);
    await start(session);
    await events.until("turn.terminal");
    await session.interrupt({ turnOnly: true });
    expect(counts(events.seen())).toEqual([[1, 0]]);
    expect(command(events.seen(), "dev")).toMatchObject({ status: "running" });
    await session.close();
    await run.assertExit([0]);
  });

  it("end with what they did when that is after a Stop that Codex refused", async () => {
    const end = holdLine(/"item\/completed"/);
    const run = replay("background-refused-then-fails", { beforeInbound: end.beforeInbound });
    const session = await run.open();
    const events = watch(session);
    await start(session);
    await events.until("turn.terminal");
    await expect(session.interrupt()).rejects.toThrow("may still be running: npm run dev");
    end.release();
    await events.until("background.updated", 2);
    await session.close();
    const seen = await events.done;
    expect(command(seen, "dev")).toMatchObject({
      status: "failed",
      exitCode: 1,
      outputPreview: "port in use",
    });
    await run.assertExit([0]);
  });

  it("end with the Codex process", async () => {
    const run = replay("background-process-exit");
    const session = await run.open();
    const events = watch(session);
    await start(session);
    await events.until("turn.terminal");
    await start(session, "retry");
    const seen = await events.done;
    expect(command(seen, "dev")).toMatchObject({ status: "interrupted" });
    expect(counts(seen)).toEqual([
      [1, 0],
      [0, 0],
    ]);
    expect(seen.at(-1)).toMatchObject({ type: "session.updated", status: "error" });
    await run.assertExit([143]);
  });

  it("are still counted when Codex refuses to stop them, and end with the session", async () => {
    const run = replay("background-clean-refused");
    const session = await run.open();
    const events = watch(session);
    await start(session);
    await events.until("turn.terminal");
    await expect(session.interrupt()).rejects.toThrow("may still be running: npm run dev");
    await session.close();
    const seen = await events.done;
    expect(counts(seen)).toEqual([
      [1, 0],
      [0, 0],
    ]);
    expect(command(seen, "dev")).toMatchObject({ status: "interrupted" });
    assertContract(seen, 1, ["dev"]);
    await run.assertExit([0]);
  });
});
