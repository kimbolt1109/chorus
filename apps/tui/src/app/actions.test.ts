import type { ThreadSnapshot, Topic, TurnItem } from "@chorus/core";
import { describe, expect, it } from "vitest";

import type { TopicSubscriptionHandlers, UrielClient } from "@/client/urielClient.js";
import { createActions, nextPermissionMode } from "./actions.js";
import { createAppState, type AppState } from "./state.js";

const thought: TurnItem = {
  id: "th1",
  type: "reasoning",
  status: "running",
  text: "Let me",
  streaming: true,
};

const snapshot: ThreadSnapshot = {
  // Only the id is read on the way to the output subscriptions.
  thread: { id: "t1" } as ThreadSnapshot["thread"],
  runs: [],
  items: [{ runId: "r1", item: thought }],
  requests: [],
  hasOlder: false,
};

interface Subscription {
  readonly topic: Topic;
  readonly handlers: TopicSubscriptionHandlers<unknown, unknown>;
  closed: boolean;
}

function harness(
  request: (method: string, params: unknown) => Promise<unknown> = async () => ({}),
) {
  const subscriptions: Subscription[] = [];
  const client = {
    request,
    subscribe: (topic: Topic, handlers: TopicSubscriptionHandlers<unknown, unknown>) => {
      const subscription = { topic, handlers, closed: false };
      subscriptions.push(subscription);
      return () => {
        subscription.closed = true;
      };
    },
  } as unknown as UrielClient;
  let state: AppState = createAppState({ serverUrl: "http://127.0.0.1:4317" });
  const actions = createActions({
    client,
    getState: () => state,
    setState: (update) => {
      state = update(state);
    },
    env: {},
  });
  const open = (kind: Topic["kind"]) =>
    subscriptions.filter((entry) => entry.topic.kind === kind && !entry.closed);
  return { actions, open, liveOutput: () => state.liveOutput, state: () => state };
}

describe("nextPermissionMode", () => {
  it("goes through the modes the provider supports and wraps", () => {
    expect(nextPermissionMode("plan", ["plan", "ask"])).toBe("ask");
    expect(nextPermissionMode("ask", ["plan", "ask"])).toBe("plan");
    expect(nextPermissionMode("ask", undefined)).toBe("edits");
  });

  it("leads from an unsupported mode to a supported one, also when there is only one", () => {
    expect(nextPermissionMode("ask", ["full"])).toBe("full");
    expect(nextPermissionMode("full", ["full"])).toBe("full");
    expect(nextPermissionMode("ask", [])).toBe("ask");
  });
});

describe("Stop", () => {
  it("names the run at work, and none when only something in the background is left", async () => {
    const asked: unknown[] = [];
    const { actions, open } = harness(async (method, params) => {
      if (method === "threads.interrupt") asked.push(params);
      return {};
    });
    await actions.openThread("t1");
    const run = { id: "r1", status: "waiting" } as ThreadSnapshot["runs"][number];
    const [thread] = open("thread");
    thread?.handlers.onSnapshot({ ...snapshot, runs: [run] }, 1);
    await actions.interrupt();
    thread?.handlers.onSnapshot({ ...snapshot, runs: [{ ...run, status: "completed" }] }, 2);
    await actions.interrupt();
    expect(asked).toEqual([{ threadId: "t1", runId: "r1" }, { threadId: "t1" }]);
  });
});

describe("live output across a re-sent thread snapshot", () => {
  it("subscribes again, so a running thought is replaced whole and not left as its tail", async () => {
    const { actions, open, liveOutput } = harness();
    await actions.openThread("t1");
    const [thread] = open("thread");
    thread?.handlers.onSnapshot(snapshot, 1);
    const [first] = open("output");
    first?.handlers.onOutput?.("replace", "Let me see the plan");

    // The thread stream overflowed and was subscribed again, which sends its snapshot once more.
    thread?.handlers.onSnapshot(snapshot, 2);
    const outputs = open("output");
    expect(outputs).toHaveLength(1);
    expect(outputs[0]).not.toBe(first);
    outputs[0]?.handlers.onOutput?.("replace", "Let me see the plan");
    outputs[0]?.handlers.onOutput?.("append", " tail");

    expect(liveOutput()).toEqual({ th1: "Let me see the plan tail" });
  });
});

describe("live text of a reply", () => {
  const reply = (id: string, streaming: boolean): ThreadSnapshot["items"][number] => ({
    runId: "r1",
    item: {
      id,
      type: "assistant_message",
      status: streaming ? "running" : "completed",
      text: "The plan",
      streaming,
    },
  });

  it("is followed while the reply is written, and not after", async () => {
    const { actions, open, liveOutput, state } = harness();
    await actions.openThread("t1");
    const [thread] = open("thread");
    thread?.handlers.onSnapshot(
      { ...snapshot, items: [reply("done", false), reply("m1", true)] },
      1,
    );
    expect(open("output").map((entry) => entry.topic)).toEqual([
      { kind: "output", threadId: "t1", itemId: "m1" },
    ]);
    open("output")[0]?.handlers.onOutput?.("replace", "The plan has two");
    open("output")[0]?.handlers.onOutput?.("append", " steps");
    expect(liveOutput()).toEqual({ m1: "The plan has two steps" });

    const finished = { ...reply("m1", false).item, text: "The plan has two steps." } as TurnItem;
    thread?.handlers.onEvent({ type: "item.upserted", runId: "r1", item: finished }, 2);

    expect(open("output")).toEqual([]);
    expect(liveOutput()).toEqual({});
    expect(state().thread?.items.at(-1)?.item).toEqual(finished);
  });
});

describe("live output of a command", () => {
  const command = (status: "pending" | "running"): TurnItem => ({
    id: "c1",
    type: "command",
    status,
    command: "pnpm test",
    outputTruncated: false,
  });

  it("is asked for once the command runs, because the server has none before that", async () => {
    const { actions, open } = harness();
    await actions.openThread("t1");
    const [thread] = open("thread");
    thread?.handlers.onSnapshot(
      { ...snapshot, items: [{ runId: "r1", item: command("pending") }] },
      1,
    );
    expect(open("output")).toEqual([]);
    thread?.handlers.onEvent({ type: "item.upserted", runId: "r1", item: command("running") }, 2);
    expect(open("output").map(({ topic }) => topic)).toEqual([
      { kind: "output", threadId: "t1", itemId: "c1" },
    ]);
  });
});

describe("loading older turns", () => {
  const turn = (id: string, ordinal: number) =>
    ({ id, ordinal }) as unknown as ThreadSnapshot["runs"][number];
  const longThread = (id: string): ThreadSnapshot => ({
    thread: { id } as ThreadSnapshot["thread"],
    runs: [turn(`${id}-9`, 9)],
    items: [],
    requests: [],
    hasOlder: true,
  });

  function historyRig() {
    const asked: { params: unknown; answer: (page: unknown) => void; fail: (e: Error) => void }[] =
      [];
    const rig = harness(
      (_method, params) =>
        new Promise((answer, fail) => {
          asked.push({ params, answer, fail });
        }),
    );
    const show = async (id: string) => {
      await rig.actions.openThread(id);
      rig.open("thread")[0]?.handlers.onSnapshot(longThread(id), 1);
    };
    const shownTurns = () =>
      rig
        .state()
        .thread?.runs.map((run) => run.id)
        .sort();
    return { ...rig, asked, show, shownTurns };
  }

  it("adds them to the thread they were asked for", async () => {
    const { actions, asked, show, shownTurns, state } = historyRig();
    await show("a");
    const loading = actions.loadOlder();
    expect(state().loadingOlder).toBe(true);
    asked[0]?.answer({ runs: [turn("a-8", 8)], items: [], hasOlder: false });
    await loading;
    expect(shownTurns()).toEqual(["a-8", "a-9"]);
    expect(state().loadingOlder).toBe(false);
  });

  it("drops them when another thread was opened meanwhile, which can load its own at once", async () => {
    const { actions, asked, show, shownTurns, state } = historyRig();
    await show("a");
    const first = actions.loadOlder();
    await show("b");
    expect(state().loadingOlder).toBe(false);
    const second = actions.loadOlder();
    expect(asked.map((entry) => entry.params)).toMatchObject([
      { threadId: "a" },
      { threadId: "b" },
    ]);

    asked[0]?.answer({ runs: [turn("a-8", 8)], items: [], hasOlder: false });
    await first;
    expect(shownTurns()).toEqual(["b-9"]);
    expect(state().thread?.hasOlder).toBe(true);
    expect(state().loadingOlder).toBe(true);

    asked[1]?.answer({ runs: [turn("b-8", 8)], items: [], hasOlder: false });
    await second;
    expect(shownTurns()).toEqual(["b-8", "b-9"]);
    expect(state().loadingOlder).toBe(false);
  });

  it("can be asked for again after the thread was closed while they were loading", async () => {
    const { actions, asked, show, open, state } = historyRig();
    await show("a");
    const loading = actions.loadOlder();
    open("thread")[0]?.handlers.onEnd?.("removed");
    asked[0]?.answer({ runs: [turn("a-8", 8)], items: [], hasOlder: false });
    await loading;
    expect(state().thread).toBeNull();
    expect(state().loadingOlder).toBe(false);
  });

  it("says nothing about a failure in a thread that is no longer open", async () => {
    const { actions, asked, show, state } = historyRig();
    await show("a");
    const loading = actions.loadOlder();
    await show("b");
    asked[0]?.fail(new Error("Thread not found"));
    await loading;
    expect(state().toast).toBeNull();
  });
});
