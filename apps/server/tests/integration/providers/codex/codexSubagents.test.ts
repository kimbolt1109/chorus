import type { AdapterEvent } from "@chorus/core";
import { describe, expect, it, vi } from "vitest";

import { assertContract, items, replay, start, watch } from "./codexReplay.js";

vi.setConfig({ testTimeout: 20_000, hookTimeout: 20_000 });

/** The events of each turn, up to and with its end; what comes after the last one is not in it. */
function byTurn(events: readonly AdapterEvent[]): AdapterEvent[][] {
  const turns: AdapterEvent[][] = [[]];
  for (const event of events) {
    turns.at(-1)?.push(event);
    if (event.type === "turn.terminal") turns.push([]);
  }
  return turns;
}

const counts = (events: readonly AdapterEvent[] = []) =>
  events.flatMap((event) =>
    event.type === "background.updated" ? [[event.pendingCount, event.agentCount]] : [],
  );
const notices = (events: readonly AdapterEvent[]) =>
  items(events).flatMap((item) => (item.type === "notice" ? [item.text] : []));

describe("Subagents of a Codex turn", () => {
  it("are stopped with their turn, and a program from an earlier turn goes on until asked", async () => {
    const run = replay("stop-subagent");
    const session = await run.open();
    const events = watch(session);
    await start(session);
    await events.until("turn.terminal");
    await start(session, "retry");
    await vi.waitFor(() => expect(items(events.seen()).some(({ id }) => id === "wait")).toBe(true));
    await session.interrupt();
    expect((await events.until("turn.terminal", 2))[1]).toMatchObject({
      status: "interrupted",
      sessionReusable: true,
    });
    await start(session, "again");
    await events.until("turn.terminal", 3);
    await session.interrupt();
    await session.close();
    const seen = await events.done;

    const [first, stopped, third, after] = byTurn(seen);
    // The program that the subagent left running is no agent: a team does not wait for it.
    expect(counts(first)).toEqual([[1, 0]]);
    expect(counts(stopped)).toEqual([]);
    expect(counts(third)).toEqual([]);
    expect(counts(after)).toEqual([[0, 0]]);
    expect(notices(seen)).toEqual([]);
    assertContract(seen, 3);
    await run.assertExit([0]);
  });

  it("are said to go on when Codex does not stop them, and can be stopped again", async () => {
    const run = replay("stop-subagent-refused", { timeouts: { commandEndTimeoutMs: 50 } });
    const session = await run.open();
    const events = watch(session);
    await start(session);
    await vi.waitFor(() =>
      expect(items(events.seen()).some(({ status }) => status === "completed")).toBe(true),
    );
    await session.interrupt();
    await events.until("turn.terminal");
    await session.interrupt();
    await session.close();
    const seen = await events.done;

    const [stopped, after] = byTurn(seen);
    expect(notices(stopped ?? [])).toEqual([
      "A stopped command may still be running: npm run deploy. A stopped subagent may still be working. Check them before you restore files.",
    ]);
    expect(counts(stopped)).toEqual([[1, 1]]);
    expect(counts(after)).toEqual([
      [1, 0],
      [0, 0],
    ]);
    assertContract(seen, 1);
    await run.assertExit([0]);
  });

  it("are counted while they work past their turn, and then the programs they left", async () => {
    const run = replay("background-subagent");
    const session = await run.open();
    const events = watch(session);
    await start(session);
    await events.until("turn.terminal");
    await start(session, "retry");
    await events.until("turn.terminal", 2);
    await start(session, "again");
    await events.until("turn.terminal", 3);
    await session.close();
    const seen = await events.done;

    const [first, second, third] = byTurn(seen);
    expect(counts(first)).toEqual([[1, 1]]);
    expect(counts(second).at(-1)).toEqual([1, 0]);
    expect(counts(third)).toEqual([[0, 0]]);
    assertContract(seen, 3);
    await run.assertExit([0]);
  });

  it("ask the owner, during their turn and after it, and stop asking when it is stopped", async () => {
    const run = replay("subagent-asks");
    const session = await run.open();
    const events = watch(session);
    const asked = async (count: number) =>
      (await events.until("request.opened", count))[count - 1]!.request;
    await start(session);

    // Not the one of a thread that this session knows nothing of.
    const patch = await asked(1);
    expect(patch).toMatchObject({
      title: "A helper asks: Apply file changes",
      detail: "C:\\work\\hello.txt",
      diff: expect.stringContaining("+hi"),
    });
    await session.respond(patch.id, { type: "option", optionId: "accept" });
    const question = await asked(2);
    expect(question).toMatchObject({ kind: "question", title: "A helper asks: Target" });
    await session.respond(question.id, { type: "answers", answers: { where: "staging" } });

    await events.until("turn.terminal");
    const late = await asked(3);
    expect(late).toMatchObject({
      title: "A helper asks: Run command (may leave the sandbox)",
      detail: "npm run deploy",
    });
    await session.respond(late.id, { type: "option", optionId: "accept" });
    const takenBack = await asked(4);
    await events.until("request.resolved", 4);
    await expect(session.respond(takenBack.id, { type: "decline" })).rejects.toMatchObject({
      code: "validation",
    });

    await start(session, "again");
    const push = await asked(5);
    const stopped = session.interrupt();
    await expect(
      session.respond(push.id, { type: "option", optionId: "accept" }),
    ).rejects.toMatchObject({ code: "validation" });
    await stopped;
    await events.until("turn.terminal", 2);
    await session.close();
    const seen = await events.done;

    const outcomes = seen.flatMap((event) =>
      event.type === "request.resolved" ? [event.outcome] : [],
    );
    expect(outcomes).toEqual(["answered", "answered", "answered", "cancelled", "cancelled"]);
    // What a subagent asks while its turn is being stopped is refused, and never shown.
    expect(seen.filter(({ type }) => type === "request.opened")).toHaveLength(5);
    assertContract(seen, 2);
    await run.assertExit([0]);
  });
});
