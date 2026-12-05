import type { AdapterEvent } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { CodexItems, commandText, itemSnapshot, patchChanges } from "./codexItems.js";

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
      inputPreview: expect.stringContaining("[redacted]"),
    });
    expect(itemSnapshot({ type: "futureItem", id: "future" }, true)).toBeUndefined();
  });

  it("streams command output, redacts split headers and settles the preview", () => {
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
      delta: "hello\nAuthorization: Bear",
    });
    items.update("item/commandExecution/outputDelta", {
      itemId: "command",
      delta: "er private-value\nend",
    });
    items.update("item/completed", {
      item: { id: "command", type: "commandExecution", status: "completed", exitCode: 2 },
    });
    expect(events.filter((event) => event.type === "output.delta").map(({ text }) => text)).toEqual(
      ["hello\n", "Authorization: [redacted]\n", "end"],
    );
    expect(items.get("command")).toMatchObject({
      status: "completed",
      exitCode: 2,
      outputPreview: "hello\nAuthorization: [redacted]\nend",
    });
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
