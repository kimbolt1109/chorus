import type { TurnItem } from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  IdleGuard,
  TurnLedger,
  createActiveTurn,
  type SettleStatus,
} from "@/infrastructure/providers/acp/acpTurn.js";
import { genericToolFacts } from "@/infrastructure/providers/acp/acpToolCalls.js";

interface Rig {
  ledger: TurnLedger;
  emitted: TurnItem[];
  ignored: string[];
}

function rig(options: { usageEndsReply?: boolean } = {}): Rig {
  const emitted: TurnItem[] = [];
  const ignored: string[] = [];
  let next = 0;
  const ledger = new TurnLedger({
    emit: (item) => emitted.push(item),
    newId: () => `id-${(next += 1)}`,
    normalizeToolCall: genericToolFacts,
    usageEndsReply: options.usageEndsReply ?? false,
    onIgnored: (kind) => ignored.push(kind),
  });
  return { ledger, emitted, ignored };
}

function chunk(text: string) {
  return { sessionUpdate: "agent_message_chunk", content: { type: "text", text } };
}

const COMPLETED: SettleStatus = { open: "completed", text: "completed" };

function last(items: TurnItem[]): TurnItem | undefined {
  return items[items.length - 1];
}

describe("TurnLedger messages", () => {
  it("grows one assistant message from consecutive chunks", () => {
    const { ledger, emitted } = rig();
    ledger.applyUpdate(chunk("Hel"));
    ledger.applyUpdate(chunk("lo"));
    expect(emitted).toEqual([
      { id: "id-1", type: "assistant_message", status: "running", text: "Hel", streaming: true },
      { id: "id-1", type: "assistant_message", status: "running", text: "Hello", streaming: true },
    ]);
    ledger.settle(COMPLETED);
    expect(last(emitted)).toEqual({
      id: "id-1",
      type: "assistant_message",
      status: "completed",
      text: "Hello",
      streaming: false,
    });
    expect(ledger.replyText()).toBe("Hello");
  });

  it("closes the message when a tool call starts and opens a new one afterwards", () => {
    const { ledger, emitted } = rig();
    ledger.applyUpdate(chunk("before"));
    ledger.applyUpdate({ sessionUpdate: "tool_call", toolCallId: "t1", kind: "read" });
    ledger.applyUpdate(chunk("after"));
    const types = emitted.map((item) => `${item.type}:${item.id}`);
    expect(types).toEqual([
      "assistant_message:id-1",
      "assistant_message:id-1",
      "tool_call:t1",
      "assistant_message:id-2",
    ]);
    expect(emitted[1]).toMatchObject({ streaming: false, status: "completed" });
    expect(ledger.replyText()).toBe("beforeafter");
  });

  it("turns thought chunks into reasoning and ends them when the reply text starts", () => {
    const { ledger, emitted } = rig();
    ledger.applyUpdate({
      sessionUpdate: "agent_thought_chunk",
      content: { type: "text", text: "hmm" },
    });
    ledger.applyUpdate(chunk("answer"));
    expect(emitted.map((item) => item.type)).toEqual([
      "reasoning",
      "reasoning",
      "assistant_message",
    ]);
    expect(emitted[1]).toMatchObject({ text: "hmm", streaming: false, status: "completed" });
    expect(ledger.replyText()).toBe("answer");
  });

  it("ignores non-text chunks and reports unknown update kinds", () => {
    const { ledger, emitted, ignored } = rig();
    ledger.applyUpdate({ sessionUpdate: "agent_message_chunk", content: { type: "image" } });
    ledger.applyUpdate({ sessionUpdate: "available_commands_update" });
    ledger.applyUpdate({ sessionUpdate: "session_info_update" });
    expect(emitted).toEqual([]);
    expect(ignored).toEqual(["available_commands_update", "session_info_update"]);
  });
});

describe("TurnLedger tool calls", () => {
  it("upserts one item per tool call id and counts it once", () => {
    const { ledger, emitted } = rig();
    ledger.applyUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "t1",
      kind: "execute",
      status: "in_progress",
      rawInput: { command: "ls" },
    });
    expect(ledger.hasOpenToolCall()).toBe(true);
    ledger.applyUpdate({
      sessionUpdate: "tool_call_update",
      toolCallId: "t1",
      status: "completed",
    });
    expect(emitted.map((item) => item.status)).toEqual(["running", "completed"]);
    expect(emitted[1]).toMatchObject({ type: "command", command: "ls" });
    expect(ledger.toolCallCount()).toBe(1);
    expect(ledger.hasOpenToolCall()).toBe(false);
  });

  it("settles a call that never finished with the status for the way the turn ended", () => {
    const { ledger, emitted } = rig();
    ledger.applyUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "t1",
      kind: "edit",
      status: "pending",
    });
    ledger.settle({ open: "interrupted", text: "interrupted" });
    expect(last(emitted)).toMatchObject({ id: "t1", status: "interrupted" });
    expect(ledger.hasOpenToolCall()).toBe(false);
  });

  it("does not republish finished calls when settling", () => {
    const { ledger, emitted } = rig();
    ledger.applyUpdate({ sessionUpdate: "tool_call", toolCallId: "t1", status: "completed" });
    const before = emitted.length;
    ledger.settle(COMPLETED);
    expect(emitted).toHaveLength(before);
  });
});

describe("TurnLedger plan and usage", () => {
  it("publishes a plan as a todo_list and updates the same item", () => {
    const { ledger, emitted } = rig();
    const plan = (status: string) => ({
      sessionUpdate: "plan",
      entries: [{ content: "write tests", status }, { content: "ship" }],
    });
    ledger.applyUpdate(plan("in_progress"));
    ledger.applyUpdate(plan("completed"));
    expect(emitted).toHaveLength(2);
    expect(emitted[1]).toEqual({
      id: "id-1",
      type: "todo_list",
      status: "completed",
      entries: [
        { text: "write tests", status: "completed" },
        { text: "ship", status: "pending" },
      ],
    });
  });

  it("remembers the context window figures from usage_update", () => {
    const { ledger } = rig();
    ledger.applyUpdate({ sessionUpdate: "usage_update", used: 100, size: 1000 });
    expect(ledger.usage).toEqual({ used: 100, size: 1000 });
  });

  it("ends the reply at usage_update only for agents whose replies end that way", () => {
    const keeps = rig();
    keeps.ledger.applyUpdate(chunk("a"));
    keeps.ledger.applyUpdate({ sessionUpdate: "usage_update", used: 1, size: 2 });
    expect(last(keeps.emitted)).toMatchObject({ streaming: true });

    const ends = rig({ usageEndsReply: true });
    ends.ledger.applyUpdate(chunk("a"));
    ends.ledger.applyUpdate({ sessionUpdate: "usage_update", used: 1, size: 2 });
    expect(last(ends.emitted)).toMatchObject({ streaming: false, status: "completed" });
    ends.ledger.applyUpdate(chunk("b"));
    expect(last(ends.emitted)).toMatchObject({ id: "id-2", text: "b" });
  });

  it("closes a reply as interrupted once the turn was marked interrupted", () => {
    const { ledger, emitted } = rig({ usageEndsReply: true });
    ledger.applyUpdate(chunk("cut"));
    ledger.markInterrupted();
    ledger.applyUpdate({ sessionUpdate: "usage_update", used: 1, size: 2 });
    expect(last(emitted)).toMatchObject({ streaming: false, status: "interrupted" });
  });
});

describe("IdleGuard", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function guard(overrides: { waiting?: boolean; command?: boolean; commandMs?: number } = {}) {
    const state = { waiting: overrides.waiting ?? false, command: overrides.command ?? false };
    const onHung = vi.fn();
    const idle = new IdleGuard({
      idleMs: 1000,
      commandMs: overrides.commandMs ?? 5000,
      isWaitingOnUser: () => state.waiting,
      isCommandRunning: () => state.command,
      onHung,
    });
    return { idle, onHung, state };
  }

  it("declares a turn hung after the idle time without an update", () => {
    const { idle, onHung } = guard();
    idle.start();
    vi.advanceTimersByTime(999);
    expect(onHung).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onHung).toHaveBeenCalledTimes(1);
  });

  it("restarts the wait on every update", () => {
    const { idle, onHung } = guard();
    idle.start();
    vi.advanceTimersByTime(800);
    idle.touch();
    vi.advanceTimersByTime(800);
    expect(onHung).not.toHaveBeenCalled();
    vi.advanceTimersByTime(200);
    expect(onHung).toHaveBeenCalledTimes(1);
  });

  it("keeps waiting while the user has an approval open", () => {
    const { idle, onHung, state } = guard({ waiting: true });
    idle.start();
    vi.advanceTimersByTime(10_000);
    expect(onHung).not.toHaveBeenCalled();
    state.waiting = false;
    vi.advanceTimersByTime(1000);
    expect(onHung).toHaveBeenCalledTimes(1);
  });

  it("gives a running command the longer command time", () => {
    const { idle, onHung } = guard({ command: true });
    idle.start();
    vi.advanceTimersByTime(4999);
    expect(onHung).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onHung).toHaveBeenCalledTimes(1);
  });

  it("never fires after stop", () => {
    const { idle, onHung } = guard();
    idle.start();
    idle.stop();
    idle.touch();
    vi.advanceTimersByTime(60_000);
    expect(onHung).not.toHaveBeenCalled();
  });
});

describe("createActiveTurn", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("wires a ledger that publishes items and a guard that watches its open commands", () => {
    vi.useFakeTimers();
    const emitted: TurnItem[] = [];
    const hung = vi.fn();
    const turn = createActiveTurn({
      emitItem: (item) => emitted.push(item),
      newId: () => "id-1",
      normalizeToolCall: genericToolFacts,
      usageEndsReply: false,
      onIgnored: () => undefined,
      idleMs: 1000,
      commandMs: 3000,
      isWaitingOnUser: () => false,
      onHung: hung,
    });
    expect(turn).toMatchObject({ interrupted: false, cancelTimer: null });

    turn.ledger.applyUpdate({ sessionUpdate: "tool_call", toolCallId: "t1", kind: "execute" });
    expect(emitted).toMatchObject([{ id: "t1", type: "command", status: "running" }]);

    turn.guard.start();
    vi.advanceTimersByTime(2999);
    expect(hung).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(hung).toHaveBeenCalledTimes(1);
  });
});
