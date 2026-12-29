import type { AdapterEvent } from "@chorus/core";
import { describe, expect, it, vi } from "vitest";

import { CodexItems, commandText, itemSnapshot } from "./codexItems.js";
import { patchChanges } from "./codexPatch.js";

describe("Codex item conversion", () => {
  it("renders inner command actions and maps updates with a destination to renames", () => {
    expect(commandText("powershell.exe -Command 'echo yes'", [{ command: "echo yes" }])).toBe(
      "echo yes",
    );
    expect(
      patchChanges([
        { path: "old.txt", kind: { type: "update", move_path: "new.txt" }, diff: "patch" },
        { path: "gone.txt", kind: { type: "delete" } },
      ]),
    ).toEqual([
      { path: "old.txt", kind: "rename", movePath: "new.txt", diff: "patch" },
      { path: "gone.txt", kind: "delete" },
    ]);
  });

  it("shows the whole command of an item and falls back to its actions without one", () => {
    const actions = [{ type: "search", command: "rg -l TODO" }];
    expect(
      itemSnapshot(
        {
          type: "commandExecution",
          id: "command",
          command: "/bin/bash -lc 'rg -l TODO | xargs rm'",
          commandActions: actions,
        },
        false,
      ),
    ).toMatchObject({ type: "command", command: "rg -l TODO | xargs rm" });
    expect(commandText(null, actions)).toBe("rg -l TODO");
    expect(commandText(undefined, undefined)).toBeUndefined();
    expect(commandText(null, [])).toBeUndefined();
  });

  it("keeps the command of an item when an update carries neither command nor actions", () => {
    const items = new CodexItems(
      () => undefined,
      () => "generated",
    );
    const update = (method: string, fields: Record<string, unknown>) => {
      items.update(method, { item: { id: "command", type: "commandExecution", ...fields } });
      return items.get("command");
    };
    expect(update("item/started", { command: null, commandActions: [] })).toMatchObject({
      command: "Codex command",
    });
    update("item/updated", { command: "npm test" });
    expect(update("item/completed", { command: null, commandActions: [] })).toMatchObject({
      command: "npm test",
    });
  });

  it("projects tool results and ignores unknown item variants", () => {
    expect(
      itemSnapshot(
        {
          type: "mcpToolCall",
          id: "lookup",
          server: "demo",
          tool: "lookup",
          arguments: { access_token: "private-value" },
          result: { matched: true },
        },
        true,
      ),
    ).toMatchObject({
      type: "tool_call",
      kind: "mcp",
      toolName: "demo/lookup",
      resultPreview: '{"matched":true}',
      inputPreview: '{"access_token":"private-value"}',
    });
    expect(itemSnapshot({ type: "futureItem", id: "future" }, true)).toBeUndefined();
  });

  it.each([
    [{ type: "mcpToolCall", server: "github", tool: "get_issue" }, "github get_issue"],
    [
      { type: "mcpToolCall", server: "github", tool: "get_issue", arguments: { number: 12 } },
      "github get_issue: 12",
    ],
    [{ type: "webSearch", query: "zod unions", action: null }, "zod unions"],
    [{ type: "webSearch", query: "", action: { type: "search", queries: ["a", "b"] } }, "a, b"],
    [
      { type: "webSearch", query: "x", action: { type: "openPage", url: "https://example.com" } },
      "https://example.com",
    ],
    [
      {
        type: "webSearch",
        query: "",
        action: { type: "findInPage", url: "https://example.com", pattern: "union" },
      },
      "union in https://example.com",
    ],
    [{ type: "webSearch", query: "", action: null }, "Web search"],
    [{ type: "imageView", path: "C:\\lab\\shots\\a.png" }, "shots\\a.png"],
    [
      { type: "subAgentActivity", kind: "started", agentPath: "/root/tests" },
      "/root/tests started",
    ],
    [{ type: "dynamicToolCall", tool: "lookup" }, "lookup"],
  ])("titles %j with its target", (item, title) => {
    const snapshot = itemSnapshot({ id: "t", ...item }, true, undefined, undefined, "C:\\lab");
    expect(snapshot).toMatchObject({ type: "tool_call", title });
  });

  it("titles a live item with its path inside the working folder", () => {
    const events: AdapterEvent[] = [];
    const items = new CodexItems(
      (event) => events.push(event),
      () => "new",
      "/work",
    );
    items.update("item/started", { item: { type: "imageView", id: "i", path: "/work/a.png" } });
    expect(events).toMatchObject([{ type: "item.updated", item: { title: "a.png" } }]);
  });

  it("shows what a spawned agent was asked and what it answered", () => {
    const spawn = {
      type: "collabAgentToolCall",
      id: "spawn",
      tool: "spawnAgent",
      status: "completed",
      prompt: "Check the tests.\nReport what fails.",
      agentsStates: {
        one: { status: "completed", message: "All pass" },
        two: { status: "running", message: null },
      },
    };
    expect(itemSnapshot(spawn, true)).toMatchObject({
      toolName: "spawnAgent",
      title: "Check the tests. Report what fails.",
      inputPreview: "Check the tests.\nReport what fails.",
      resultPreview: "All pass",
    });
    const wait = { ...spawn, tool: "wait", prompt: null, agentsStates: {} };
    expect(itemSnapshot(wait, true)).toMatchObject({ title: "wait" });
  });

  it("shows what a review looks at and what it found", () => {
    expect(
      itemSnapshot({ type: "enteredReviewMode", id: "in", review: "current changes" }, true),
    ).toMatchObject({ title: "Review of current changes" });
    const found = itemSnapshot({ type: "exitedReviewMode", id: "out", review: "One bug" }, true);
    expect(found).toMatchObject({ title: "Review finished", resultPreview: "One bug" });
  });

  it("shows the text, images and error of an MCP call without their JSON envelope", () => {
    const call = { type: "mcpToolCall", id: "mcp", server: "github", tool: "get_issue" };
    const text = { type: "text", text: "Title: A bug\nBody" };
    const image = { type: "image", data: "A".repeat(4096), mimeType: "image/png" };
    expect(
      itemSnapshot({ ...call, result: { content: [text, image], structuredContent: null } }, true),
    ).toMatchObject({ resultPreview: "Title: A bug\nBody\n[image/png, 3 KB]" });
    expect(
      itemSnapshot({ ...call, result: { content: [], structuredContent: { open: 3 } } }, true),
    ).toMatchObject({ resultPreview: '{"open":3}' });
    expect(
      itemSnapshot({ ...call, status: "failed", error: { message: "Not found" } }, true),
    ).toMatchObject({ status: "failed", resultPreview: "Not found" });
  });

  it("names a generated image and where it was saved", () => {
    const generation = {
      type: "imageGeneration",
      id: "image",
      status: "completed",
      revisedPrompt: "A red kite over a hill",
      result: `iVBORw0KGgo${"A".repeat(4085)}`,
    };
    expect(itemSnapshot({ ...generation, savedPath: "C:\\out\\kite.png" }, true)).toMatchObject({
      inputPreview: "A red kite over a hill",
      resultPreview: "[image/png, 3 KB]\nC:\\out\\kite.png",
    });
    expect(itemSnapshot(generation, true)).toMatchObject({ resultPreview: "[image/png, 3 KB]" });
  });

  it("keeps tool payloads intact within the preview limit and marks a longer one", () => {
    const call = { type: "dynamicToolCall", id: "call", tool: "lookup" };
    const payload = {
      name: "test",
      data: [{ refreshToken: "demo-token", Authorization: "Bearer demo-auth" }],
    };
    const short = itemSnapshot({ ...call, arguments: payload, result: payload }, true);
    expect(short).toMatchObject({
      inputPreview: JSON.stringify(payload),
      resultPreview: JSON.stringify(payload),
    });
    expect(short).not.toHaveProperty("resultTruncated");
    expect(itemSnapshot({ ...call, result: `start${"x".repeat(18_000)}` }, true)).toMatchObject({
      resultPreview: `start${"x".repeat(16_379)}`,
      resultTruncated: true,
    });
  });

  it("streams each raw command chunk immediately and retains the full preview for short output", () => {
    const events: AdapterEvent[] = [];
    const items = new CodexItems(
      (event) => events.push(event),
      () => "generated",
    );
    items.update("item/started", {
      item: { id: "command", type: "commandExecution", command: "example" },
    });
    items.update("item/commandExecution/outputDelta", {
      itemId: "command",
      delta: "hello\rAuthorization: Bear",
    });
    expect(events).toContainEqual({
      type: "output.delta",
      itemId: "command",
      text: "hello\rAuthorization: Bear",
    });
    items.update("item/commandExecution/outputDelta", {
      itemId: "command",
      delta: "er private-value\nend",
    });
    items.update("item/completed", {
      item: {
        id: "command",
        type: "commandExecution",
        status: "completed",
        exitCode: 2,
        aggregatedOutput: "hello",
      },
    });
    expect(events.filter((event) => event.type === "output.delta").map(({ text }) => text)).toEqual(
      ["hello\rAuthorization: Bear", "er private-value\nend"],
    );
    expect(items.get("command")).toMatchObject({
      status: "completed",
      exitCode: 2,
      outputPreview: "hello\rAuthorization: Bearer private-value\nend",
    });
  });

  it("keeps the longer streamed output over a shorter aggregate", () => {
    const items = new CodexItems(
      () => undefined,
      () => "generated",
    );
    const command = { id: "command", type: "commandExecution", command: "build" };
    items.update("item/started", { item: command });
    items.update("item/commandExecution/outputDelta", {
      itemId: "command",
      delta: "a".repeat(20_000),
    });
    // Longer than the kept tail but shorter than everything that was streamed.
    items.update("item/completed", {
      item: { ...command, aggregatedOutput: "b".repeat(18_000) },
    });
    expect(items.get("command")).toMatchObject({
      outputPreview: "a".repeat(16_384),
      outputTruncated: true,
    });
  });

  it("does not copy the kept output again for every further piece", () => {
    const items = new CodexItems(
      () => undefined,
      () => "generated",
    );
    const update = (delta: string) =>
      items.update("item/commandExecution/outputDelta", { itemId: "command", delta });
    items.update("item/started", {
      item: { id: "command", type: "commandExecution", command: "build" },
    });
    update("a".repeat(20_000));
    const copy = vi.spyOn(Buffer, "from");
    for (let line = 0; line < 1000; line += 1) update(`line ${line}\n`);
    const copies = copy.mock.calls.length;
    copy.mockRestore();
    expect(copies).toBe(0);
    const item = items.get("command");
    expect(item).toMatchObject({ outputTruncated: true });
    expect(item?.type === "command" && item.outputPreview).toMatch(/^a+line 0\n[^]*line 999\n$/);
  });

  it("streams a long line and keeps its tail when the command arrives after a delta", () => {
    const events: AdapterEvent[] = [];
    const items = new CodexItems(
      (event) => events.push(event),
      () => "generated",
    );
    const text = "x".repeat(17_000);
    items.update("item/commandExecution/outputDelta", { itemId: "command", delta: text });
    expect(events[0]).toEqual({ type: "output.delta", itemId: "command", text });
    items.update("item/started", {
      item: { id: "command", type: "commandExecution", command: "echo" },
    });
    expect(items.get("command")).toMatchObject({
      outputPreview: text.slice(-16_384),
      outputTruncated: true,
    });
  });

  it("preserves assistant and reasoning text across multiple deltas and completion", () => {
    const items = new CodexItems(
      () => undefined,
      () => "generated",
    );
    for (const [method, itemId, type] of [
      ["item/agentMessage/delta", "assistant", "agentMessage"],
      ["item/reasoning/textDelta", "reasoning", "reasoning"],
    ] as const) {
      items.update(method, { itemId, delta: "Authorization: Bear" });
      items.update(method, { itemId, delta: "er synthetic-content\r\n" });
      items.update("item/completed", { item: { id: itemId, type } });
      expect(items.get(itemId)).toMatchObject({
        text: "Authorization: Bearer synthetic-content\r\n",
        streaming: false,
      });
    }
  });

  it("settles streamed reasoning and reuses one id for tool plan updates", () => {
    const events: AdapterEvent[] = [];
    const items = new CodexItems(
      (event) => events.push(event),
      () => "todo",
    );
    items.update("item/reasoning/summaryTextDelta", { itemId: "reason", delta: "Investigating" });
    items.update("turn/plan/updated", {
      plan: [{ step: "Inspect evidence", status: "inProgress" }],
    });
    items.update("turn/plan/updated", {
      plan: [{ step: "Inspect evidence", status: "completed" }],
    });
    items.settle("interrupted");
    expect(items.get("reason")).toMatchObject({
      type: "reasoning",
      status: "interrupted",
      streaming: false,
      text: "Investigating",
    });
    expect(items.get("todo")).toEqual({
      id: "todo",
      status: "completed",
      type: "todo_list",
      entries: [{ text: "Inspect evidence", status: "completed" }],
    });
    expect(
      events.filter((event) => event.type === "item.updated" && event.item.id === "todo"),
    ).toHaveLength(2);
  });
});
