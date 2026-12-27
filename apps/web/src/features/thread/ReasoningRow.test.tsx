import type { TurnItem } from "@chorus/core";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { RpcContext } from "@/features/sync/useRpc";
import type { RpcClient, SubscriptionHandlers } from "@/lib/rpc/createRpcClient";

import { TranscriptItem } from "./TranscriptItem";
import { FollowStreamContext } from "./useFollowStream";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const running: Extract<TurnItem, { type: "reasoning" }> = {
  id: "r1",
  type: "reasoning",
  status: "running",
  text: "Let me",
  streaming: true,
};

function fakeRpc() {
  const topics: unknown[] = [];
  let output: SubscriptionHandlers["output"];
  let closed = 0;
  const client = {
    subscribe: (topic: unknown, handlers: SubscriptionHandlers) => {
      topics.push(topic);
      output = handlers.output;
      return () => (closed += 1);
    },
  } as unknown as RpcClient;
  return {
    value: { client, stores: {} as never },
    topics,
    closed: () => closed,
    /** One piece of the stream, and the tenth of a second in which it is drawn. */
    send: (mode: "replace" | "append", text: string) =>
      act(() => {
        output?.(mode, text);
        vi.advanceTimersByTime(100);
      }),
  };
}

const shown = () => document.querySelector("pre.snippet--reasoning")?.textContent;
const summary = () => document.querySelector(".tool__target")?.textContent;

describe("a thought that is still being written", () => {
  it("shows the live text, ahead of the last saved snapshot", () => {
    const rpc = fakeRpc();
    render(
      <RpcContext.Provider value={rpc.value}>
        <TranscriptItem item={running} threadId="t1" />
      </RpcContext.Provider>,
    );
    expect(shown()).toBe("Let me");

    rpc.send("replace", "Let me see the");
    rpc.send("append", " plan.\nThen act.");

    expect(rpc.topics).toEqual([{ kind: "output", threadId: "t1", itemId: "r1" }]);
    expect(shown()).toBe("Let me see the plan.\nThen act.");
    expect(summary()).toBe("Let me see the plan.");
  });

  it("shows the saved text and stops listening once the thought is finished", () => {
    const rpc = fakeRpc();
    const view = render(
      <RpcContext.Provider value={rpc.value}>
        <TranscriptItem item={running} threadId="t1" />
      </RpcContext.Provider>,
    );
    rpc.send("replace", "Let me see");

    view.rerender(
      <RpcContext.Provider value={rpc.value}>
        <TranscriptItem
          item={{ ...running, status: "completed", streaming: false, text: "Final thought." }}
          threadId="t1"
        />
      </RpcContext.Provider>,
    );

    fireEvent.click(document.querySelector("summary")!);
    expect(shown()).toBe("Final thought.");
    expect(rpc.closed()).toBe(1);
    expect(rpc.topics).toHaveLength(1);
  });

  it("asks the transcript to keep following each time the live text grows", () => {
    const rpc = fakeRpc();
    const seen: (string | null | undefined)[] = [];
    render(
      <RpcContext.Provider value={rpc.value}>
        <FollowStreamContext.Provider value={() => seen.push(shown())}>
          <TranscriptItem item={running} threadId="t1" />
        </FollowStreamContext.Provider>
      </RpcContext.Provider>,
    );

    rpc.send("replace", "Let me see");
    rpc.send("append", " the plan");

    expect(seen).toEqual(["Let me", "Let me see", "Let me see the plan"]);
  });
});
