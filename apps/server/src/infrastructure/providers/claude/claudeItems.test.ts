import type { AdapterEvent } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { ClaudeItems } from "./claudeItems.js";
import type { WireObject } from "./claudeWire.js";

function mapping(cwd?: string) {
  const events: AdapterEvent[] = [];
  const mapper = new ClaudeItems(
    (event) => events.push(event),
    () => "generated-id",
    cwd,
  );
  return {
    mapper,
    items: () => events.flatMap((event) => (event.type === "item.updated" ? [event.item] : [])),
    stream: (event: WireObject, extra: WireObject = {}) =>
      mapper.stream({ api_message_id: "msg", event, ...extra }),
    assistant: (...content: WireObject[]) => mapper.assistant({ message: { id: "msg", content } }),
  };
}

describe("Claude turn items", () => {
  it("titles a tool with its path inside the working folder", () => {
    const { assistant, items } = mapping("/work");
    assistant({ type: "tool_use", id: "r", name: "Read", input: { file_path: "/work/src/a.ts" } });
    expect(items()).toMatchObject([{ id: "r", type: "tool_call", title: "src/a.ts" }]);
  });

  it("matches separate assistant blocks to their streamed indices and preserves their content", () => {
    const { stream, assistant, items } = mapping();
    const thinking = "Consider a password: string field.";
    const text = "interface Login { password: string; }";
    stream({
      type: "content_block_start",
      index: 0,
      content_block: { type: "thinking", thinking: "" },
    });
    stream({ type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking } });
    assistant({ type: "thinking", thinking });
    stream({ type: "content_block_start", index: 1, content_block: { type: "text", text: "" } });
    stream({ type: "content_block_delta", index: 1, delta: { type: "text_delta", text } });
    assistant({ type: "text", text });

    expect(items().filter((item) => "text" in item && item.text !== "")).toMatchObject([
      { id: "msg", type: "reasoning", text: thinking, streaming: true, status: "running" },
      { id: "msg", type: "reasoning", text: thinking, streaming: false, status: "completed" },
      { id: "msg:1", type: "assistant_message", text, streaming: true, status: "running" },
      { id: "msg:1", type: "assistant_message", text, streaming: false, status: "completed" },
    ]);
  });

  it("marks only abandoned text blocks interrupted when the stream stops", () => {
    const { stream, items } = mapping();
    stream({
      type: "content_block_delta",
      index: 0,
      delta: { type: "text_delta", text: "Complete" },
    });
    stream({
      type: "content_block_delta",
      index: 1,
      delta: { type: "text_delta", text: "Partial" },
    });
    stream({ type: "message_stop" }, { abandoned_blocks: { from_block_index: 1 } });

    expect(items().slice(-2)).toMatchObject([
      { id: "msg", text: "Complete", status: "completed", streaming: false },
      { id: "msg:1", text: "Partial", status: "interrupted", streaming: false },
    ]);
  });

  it("keeps a background subagent active after the turn and settles it on session close", () => {
    const { mapper, assistant, items } = mapping();
    assistant(
      { type: "tool_use", name: "Agent", id: "agent", input: { description: "Follow up" } },
      { type: "tool_use", name: "Bash", id: "command", input: { command: "node --version" } },
    );
    mapper.task({
      subtype: "task_started",
      task_id: "task",
      tool_use_id: "agent",
      is_backgrounded: true,
    });
    mapper.finish("completed", true);

    expect(
      items()
        .filter((item) => item.id === "agent")
        .at(-1),
    ).toMatchObject({
      type: "subagent",
      status: "running",
    });
    expect(
      items()
        .filter((item) => item.id === "command")
        .at(-1),
    ).toMatchObject({
      type: "command",
      status: "completed",
    });

    mapper.finish("interrupted", false);
    expect(items().at(-1)).toMatchObject({ id: "agent", status: "interrupted" });
  });

  it("ends the work of an agent's own agents with it, except of those that go on by themselves", () => {
    const { mapper, items } = mapping();
    const uses = (parent: string | null, name: string, id: string) =>
      mapper.assistant({
        parent_tool_use_id: parent,
        message: { id: `msg-${id}`, content: [{ type: "tool_use", name, id, input: {} }] },
      });
    const starts = (id: string, inBackground: boolean) =>
      mapper.task({
        subtype: "task_started",
        task_id: `task-${id}`,
        tool_use_id: id,
        is_backgrounded: inBackground,
      });
    uses(null, "Agent", "outer");
    starts("outer", true);
    uses("outer", "Agent", "waited-for");
    starts("waited-for", false);
    uses("waited-for", "Write", "its-write");
    uses("outer", "Agent", "on-its-own");
    starts("on-its-own", true);
    uses("on-its-own", "Write", "own-write");

    mapper.task({ subtype: "task_notification", task_id: "task-outer", status: "stopped" });

    const latest = Object.fromEntries(items().map((item) => [item.id, item.status]));
    expect(latest).toEqual({
      outer: "interrupted",
      "waited-for": "interrupted",
      "its-write": "interrupted",
      "on-its-own": "running",
      "own-write": "running",
    });
  });

  it("uses one subagent item for task start, progress, update and notification", () => {
    const { mapper, items } = mapping();
    mapper.task({
      subtype: "task_started",
      task_id: "native-task",
      tool_use_id: "native-tool",
      subagent_type: "worker",
      description: "Review files",
    });
    mapper.task({
      subtype: "task_progress",
      task_id: "native-task",
      description: "Review in progress",
    });
    mapper.task({
      subtype: "task_updated",
      task_id: "native-task",
      patch: { status: "completed" },
    });
    mapper.task({
      subtype: "task_notification",
      task_id: "native-task",
      status: "completed",
      summary: "Found password: string.",
    });

    expect(items()).toMatchObject([
      {
        id: "native-tool",
        type: "subagent",
        name: "worker",
        description: "Review files",
        status: "running",
      },
      { id: "native-tool", type: "subagent", description: "Review in progress", status: "running" },
      { id: "native-tool", type: "subagent", status: "completed" },
      {
        id: "native-tool",
        type: "subagent",
        status: "completed",
        summary: "Found password: string.",
      },
    ]);
  });
});
