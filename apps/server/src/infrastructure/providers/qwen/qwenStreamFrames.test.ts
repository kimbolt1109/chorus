import type { AdapterEvent, TurnItem } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { QwenStreamTracker } from "./qwenStreamFrames.js";

function tracker() {
  const events: AdapterEvent[] = [];
  let next = 0;
  const stream = new QwenStreamTracker(
    (event) => events.push(event),
    () => `new-${(next += 1)}`,
    "/work",
  );
  const items = (): TurnItem[] => {
    const latest = new Map<string, TurnItem>();
    for (const event of events)
      if (event.type === "item.updated") latest.set(event.item.id, event.item);
    return [...latest.values()];
  };
  return { stream, items };
}

describe("Qwen subagents", () => {
  it("nests a subagent's tools and messages under the call that started it", () => {
    const { stream, items } = tracker();
    const read = { type: "tool_use", id: "r", name: "Read", input: { file_path: "/work/a.ts" } };
    stream.handleAssistant({
      parent_tool_use_id: null,
      message: {
        id: "main",
        content: [{ type: "tool_use", id: "a", name: "Agent", input: { description: "Look" } }],
      },
    });
    stream.handleAssistant({
      parent_tool_use_id: "a",
      message: { id: "sub", content: [{ type: "text", text: "Reading" }, read] },
    });
    stream.handleToolResults(
      { message: { content: [{ type: "tool_result", tool_use_id: "r", content: "body" }] } },
      false,
    );
    expect(items()).toMatchObject([
      { id: "a", type: "subagent" },
      { id: "sub", type: "assistant_message", parentItemId: "a" },
      { id: "r", type: "tool_call", parentItemId: "a", title: "a.ts", status: "completed" },
    ]);
    expect(items()[0]?.parentItemId).toBeUndefined();
  });

  it("keeps the texts of two agents apart while both stream", () => {
    const { stream, items } = tracker();
    const send = (parent: string | null, event: Record<string, unknown>) =>
      stream.handleStreamEvent({ parent_tool_use_id: parent, event });
    const delta = (text: string) => ({
      type: "content_block_delta",
      index: 0,
      delta: { type: "text_delta", text },
    });
    send("a", { type: "message_start", message: { id: "one" } });
    send("b", { type: "message_start", message: { id: "two" } });
    send("a", delta("first "));
    send("b", delta("second"));
    send("a", delta("agent"));
    expect(items()).toMatchObject([
      { id: "one", text: "first agent", parentItemId: "a" },
      { id: "two", text: "second", parentItemId: "b" },
    ]);
  });
});
