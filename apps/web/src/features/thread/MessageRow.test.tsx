import type { TurnItem } from "@chorus/core";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { RpcContext } from "@/features/sync/useRpc";
import type { RpcClient, SubscriptionHandlers } from "@/lib/rpc/createRpcClient";

import * as markdown from "./markdown";
import { TranscriptItem } from "./TranscriptItem";
import { FollowStreamContext } from "./useFollowStream";

vi.mock("./markdown", { spy: true });

type Message = Extract<TurnItem, { type: "assistant_message" }>;

const WRITING: Message = {
  id: "m1",
  type: "assistant_message",
  status: "running",
  text: "The plan",
  streaming: true,
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(markdown.renderMarkdown).mockClear();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

/** One message on a page, with a live stream a test can feed. */
function mount(first: Message, onFollow: () => void = () => undefined) {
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
  const rpc = { client, stores: {} as never };
  const tree = (item: Message) => (
    <RpcContext.Provider value={rpc}>
      <FollowStreamContext.Provider value={onFollow}>
        <TranscriptItem item={item} threadId="t1" />
      </FollowStreamContext.Provider>
    </RpcContext.Provider>
  );
  const view = render(tree(first));
  return {
    topics,
    closed: () => closed,
    show: (item: Message) => view.rerender(tree(item)),
    /** One piece of the stream, and the tenth of a second in which it is drawn. */
    send: (mode: "replace" | "append", text: string) =>
      act(() => {
        output?.(mode, text);
        vi.advanceTimersByTime(100);
      }),
  };
}

const shown = () => document.querySelector(".prose")?.textContent;

describe("a message that is still being written", () => {
  it("shows the live text, ahead of the last saved copy", () => {
    const page = mount(WRITING);
    expect(shown()).toBe("The plan");

    page.send("replace", "The plan has two");
    page.send("append", " **steps**.");

    expect(page.topics).toEqual([{ kind: "output", threadId: "t1", itemId: "m1" }]);
    expect(shown()).toBe("The plan has two steps.");
    expect(screen.getByText("steps").tagName).toBe("STRONG");
    expect(screen.getByLabelText("Writing")).toBeTruthy();
  });

  it("shows a saved copy that is ahead of the stream", () => {
    const page = mount(WRITING);
    page.send("replace", "The plan has");

    page.show({ ...WRITING, text: "The plan has two steps." });

    expect(shown()).toBe("The plan has two steps.");
  });

  it("shows the final text and stops listening once the message is finished", () => {
    const page = mount(WRITING);
    page.send("replace", "The plan has two");

    page.show({ ...WRITING, status: "completed", streaming: false, text: "One step." });

    expect(shown()).toBe("One step.");
    expect(screen.queryByLabelText("Writing")).toBeNull();
    expect(page.closed()).toBe(1);
    expect(page.topics).toHaveLength(1);
  });

  it("asks the transcript to keep following each time the live text grows", () => {
    const seen: (string | null | undefined)[] = [];
    const page = mount(WRITING, () => seen.push(shown()));

    page.send("replace", "The plan has");
    page.send("append", " two steps");

    expect(seen).toEqual(["The plan", "The plan has", "The plan has two steps"]);
  });

  it("does not build the same text twice when it is saved after it was streamed", () => {
    const page = mount(WRITING);
    page.send("replace", "The plan has two steps.");
    vi.mocked(markdown.renderMarkdown).mockClear();

    page.show({ ...WRITING, text: "The plan has two steps." });
    page.show({
      ...WRITING,
      status: "completed",
      streaming: false,
      text: "The plan has two steps.",
    });

    expect(shown()).toBe("The plan has two steps.");
    expect(markdown.renderMarkdown).not.toHaveBeenCalled();
  });
});

describe("a finished message", () => {
  it("shows its text without asking for a stream", () => {
    const page = mount({ ...WRITING, status: "completed", streaming: false, text: "All done." });
    expect(shown()).toBe("All done.");
    expect(page.topics).toEqual([]);
  });
});
