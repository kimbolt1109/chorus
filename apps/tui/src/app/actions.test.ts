import type { ThreadSnapshot, Topic, TurnItem } from "@chorus/core";
import { describe, expect, it } from "vitest";

import type { TopicSubscriptionHandlers, UrielClient } from "@/client/urielClient.js";
import { createActions } from "./actions.js";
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

function harness() {
  const subscriptions: Subscription[] = [];
  const client = {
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
  return { actions, open, liveOutput: () => state.liveOutput };
}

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
