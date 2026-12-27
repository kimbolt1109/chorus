import { describe, expect, it, vi } from "vitest";

import { JsonRpcError } from "@/infrastructure/process/jsonRpcPeer.js";

import { CodexSubagents } from "./codexSubagents.js";

const OWN = "own-thread";
const AGENT = "agent-thread";

/** Subagents of a Codex that does what it is asked, unless `ask` says otherwise. */
function setUp(answer: (method: string, params: Record<string, unknown>) => unknown = () => ({})) {
  const asked: string[] = [];
  const onChange = vi.fn();
  const subagents = new CodexSubagents({
    threadId: () => OWN,
    ask: async (method, params) => {
      asked.push(`${method} ${String(params.threadId)}`);
      return answer(method, params);
    },
    onChange,
    endTimeoutMs: 20,
  });
  const receive = (method: string, params: Record<string, unknown>, threadId = AGENT) =>
    subagents.receive(method, { threadId, ...params }, "own-turn");
  return {
    asked,
    onChange,
    subagents,
    receive,
    starts: (id: string, rootTurnId?: string, threadId = AGENT) =>
      receive("turn/started", { turn: { id, rootTurnId } }, threadId),
    ends: (id: string) => receive("turn/completed", { turn: { id } }),
    runs: (turnId: string, id: string) =>
      receive("item/started", {
        turnId,
        item: { type: "commandExecution", id, command: `run ${id}`, status: "inProgress" },
      }),
  };
}

const list = (...ids: string[]) => ({
  data: ids.map((itemId) => ({ itemId, processId: itemId })),
  nextCursor: null,
});

describe("CodexSubagents", () => {
  it("takes the frames of other threads, and leaves the session's own", () => {
    const { receive } = setUp();
    expect(receive("item/agentMessage/delta", { turnId: "t" })).toBe(true);
    expect(receive("turn/started", { turn: { id: "t" } }, OWN)).toBe(false);
  });

  it("counts work as background only once the turn that asked for it is over", () => {
    const { subagents, starts, runs } = setUp();
    starts("a", "own-turn");
    runs("a", "x");
    expect(subagents.workOf("own-turn")).toEqual({ agents: 1, commands: ["run x"], pending: 1 });
    expect(subagents.background().pending).toBe(0);
    subagents.leave("own-turn");
    expect(subagents.background()).toEqual({ agents: 1, commands: ["run x"], pending: 1 });
  });

  it("takes an agent for one of the running turn when Codex does not name its root", () => {
    const { subagents, starts } = setUp();
    starts("a");
    expect(subagents.workOf("own-turn").agents).toBe(1);
  });

  it("forgets all that a closed thread did", () => {
    const { subagents, starts, runs, receive, onChange } = setUp();
    starts("a", "own-turn");
    runs("a", "x");
    receive("thread/status/changed", { status: { type: "idle" } });
    expect(subagents.workOf("own-turn").agents).toBe(1);
    onChange.mockClear();
    receive("thread/status/changed", { status: { type: "notLoaded" } });
    expect(subagents.workOf("own-turn").pending).toBe(0);
    expect(onChange).toHaveBeenCalled();
  });

  it("keeps a program for running when Codex cannot say what runs", async () => {
    const { subagents, starts, runs, ends } = setUp(() => {
      throw new Error("unknown method");
    });
    starts("a", "own-turn");
    runs("a", "x");
    ends("a");
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(subagents.workOf("own-turn")).toEqual({ agents: 0, commands: ["run x"], pending: 1 });
  });

  it("stops the agents of one turn only, and those that they start meanwhile", async () => {
    const rig = setUp((method, { threadId, turnId }) => {
      if (method !== "turn/interrupt") return list();
      if (turnId === "a") rig.starts("late", "own-turn", "late-thread");
      rig.subagents.receive("turn/completed", { threadId, turn: { id: turnId } }, undefined);
      return {};
    });
    rig.starts("earlier", "earlier-turn", "earlier-thread");
    rig.starts("a", "own-turn");
    await rig.subagents.stop("own-turn");
    expect(rig.asked).toEqual([`turn/interrupt ${AGENT}`, "turn/interrupt late-thread"]);
    expect(rig.subagents.workOf("own-turn").pending).toBe(0);
    expect(rig.subagents.workOf("earlier-turn").agents).toBe(1);
  });

  it("believes Codex when it says that the agent's turn is over", async () => {
    const { subagents, starts } = setUp(() => {
      throw new JsonRpcError(-32600, "no active turn to interrupt");
    });
    starts("a", "own-turn");
    await subagents.stop("own-turn");
    expect(subagents.workOf("own-turn").pending).toBe(0);
  });

  it("does not take a command for running that Codex no longer lists after a stop", async () => {
    const { subagents, starts, runs } = setUp((method, { threadId, turnId }) => {
      if (method === "turn/interrupt") {
        subagents.receive("turn/completed", { threadId, turn: { id: turnId } }, undefined);
      }
      return list("another");
    });
    starts("a", "own-turn");
    runs("a", "x");
    await subagents.stop("own-turn");
    expect(subagents.workOf("own-turn").pending).toBe(0);
  });
});
