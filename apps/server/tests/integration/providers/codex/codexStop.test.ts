import { describe, expect, it, vi } from "vitest";

import { assertContract, holdLine, items, replay, start, watch } from "./codexReplay.js";

vi.setConfig({ testTimeout: 20_000, hookTimeout: 20_000 });

describe("Stop during a Codex command", () => {
  it("ends the turn's own command, and only that, before it reports the turn as stopped", async () => {
    const end = holdLine(/"item\/completed"/);
    const run = replay("stop-ends-command", { beforeInbound: end.beforeInbound });
    const session = await run.open();
    const events = watch(session);
    await start(session);
    await events.until("item.updated");
    let isStopped = false;
    void events.until("turn.terminal").then(() => {
      isStopped = true;
    });
    await session.interrupt();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(isStopped).toBe(false);
    end.release();
    expect((await events.until("turn.terminal"))[0]).toMatchObject({
      status: "interrupted",
      sessionReusable: true,
    });
    await start(session, "retry");
    await events.until("turn.terminal", 2);
    await session.close();
    const seen = await events.done;
    const command = items(seen).filter(({ id }) => id === "job");
    expect(command.at(-1)).toMatchObject({ status: "interrupted", outputPreview: "half done" });
    expect(command.at(-1)).not.toHaveProperty("exitCode", -1);
    expect(items(seen).some(({ type }) => type === "notice")).toBe(false);
    assertContract(seen, 2);
    await run.assertExit([0]);
  });

  it("takes back an open approval at once, while a command of the turn still ends", async () => {
    const end = holdLine(/"item\/completed"/);
    const run = replay("stop-open-approval", { beforeInbound: end.beforeInbound });
    const session = await run.open();
    const events = watch(session);
    await start(session);
    const opened = (await events.until("request.opened"))[0];
    if (opened?.type !== "request.opened") throw new Error("Codex asked for no approval");
    await session.interrupt();
    expect((await events.until("request.resolved"))[0]).toMatchObject({
      requestId: opened.request.id,
      outcome: "cancelled",
    });
    expect(events.seen().some(({ type }) => type === "turn.terminal")).toBe(false);
    end.release();
    await events.until("turn.terminal");
    await session.close();
    assertContract(await events.done, 1);
    await run.assertExit([0]);
  });

  it.each([
    { reason: "Codex refuses to say what runs", fixture: "stop-refused", left: [] },
    { reason: "the program does not end", fixture: "stop-program-stays", left: ["job"] },
  ])("says that the command may still be running when $reason", async ({ fixture, left }) => {
    const run = replay(fixture, { timeouts: { commandEndTimeoutMs: 50 } });
    const session = await run.open();
    const events = watch(session);
    await start(session);
    await events.until("item.updated");
    await session.interrupt();
    expect((await events.until("turn.terminal"))[0]).toMatchObject({
      status: "interrupted",
      sessionReusable: true,
    });
    await session.close();
    const seen = await events.done;
    const notice = seen.findIndex(
      (event) => event.type === "item.updated" && event.item.type === "notice",
    );
    expect(seen[notice]).toMatchObject({
      item: {
        level: "warning",
        text: "A stopped command may still be running: npm run deploy. Check it before you restore files.",
      },
    });
    expect(notice).toBeLessThan(seen.findIndex(({ type }) => type === "turn.terminal"));
    // A program that Codex still lists is followed, so its row stays and can be stopped again.
    const counted = seen.flatMap((event) =>
      event.type === "background.updated" ? [event.pendingCount] : [],
    );
    expect(counted).toEqual(left.length === 0 ? [] : [1, 0]);
    assertContract(seen, 1, left);
    await run.assertExit([0]);
  });
});
