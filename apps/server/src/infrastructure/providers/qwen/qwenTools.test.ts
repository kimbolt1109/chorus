import type { TurnItem } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { finishQwenTool, openQwenTool } from "./qwenTools.js";

function open(name: string, input: Record<string, unknown>): TurnItem {
  const item = openQwenTool({ id: "t", name, input }, "parent", "/work");
  if (item === undefined) throw new Error(`Expected an item for ${name}`);
  return item;
}

describe("Qwen tools", () => {
  it.each([
    ["run_shell_command", { command: "npm test" }, { type: "command", command: "npm test" }],
    [
      "edit",
      { file_path: "/work/a.ts" },
      { type: "file_change", changes: [{ path: "/work/a.ts", kind: "modify" }] },
    ],
    [
      "write_file",
      { file_path: "/work/a.ts" },
      { type: "file_change", changes: [{ path: "/work/a.ts", kind: "modify" }] },
    ],
    [
      "grep_search",
      { pattern: "TODO", path: "/work/src" },
      { kind: "search", title: "TODO in src" },
    ],
    ["glob", { pattern: "**/*.ts" }, { kind: "search", title: "**/*.ts" }],
    ["web_fetch", { url: "https://example.com" }, { kind: "fetch", title: "https://example.com" }],
    ["agent", { description: "Check tests" }, { type: "subagent", description: "Check tests" }],
    ["task", { description: "Check tests" }, { type: "subagent", description: "Check tests" }],
    ["Bash", { command: "npm test" }, { type: "command", command: "npm test" }],
  ])("shows %s like the same tool of Claude", (name, input, expected) => {
    expect(open(name, input)).toMatchObject({
      id: "t",
      status: "running",
      parentItemId: "parent",
      ...expected,
    });
  });

  it("counts lines from one, as 0.x counts them from zero, and shows the input as it was sent", () => {
    const input = { file_path: "/work/src/a.ts", offset: 10, limit: 20 };
    expect(open("read_file", input)).toMatchObject({
      kind: "read",
      toolName: "Read",
      title: "src/a.ts lines 11-30",
      inputPreview: JSON.stringify(input),
    });
    expect(open("read_file", { absolute_path: "/work/a.ts" })).toMatchObject({ title: "a.ts" });
    expect(open("Read", input)).toMatchObject({ title: "src/a.ts lines 10-29" });
  });

  it.each([
    ["TodoWrite", "description"],
    ["todo_write", "content"],
  ])("lists the entries of %s, which names them by %s", (name, field) => {
    const todos = [
      { [field]: "Read", status: "completed" },
      { [field]: "Fix", status: "in_progress" },
      { [field]: "Test", status: "blocked" },
      { [field]: "Ship", status: "cancelled" },
      { [field]: "Tell", status: "pending" },
    ];
    expect(open(name, { todos })).toMatchObject({
      type: "todo_list",
      entries: [
        { text: "Read", status: "completed" },
        { text: "Fix", status: "in_progress" },
        { text: "Test", status: "pending" },
        { text: "Tell", status: "pending" },
      ],
    });
  });

  it("shows a tool it does not know as a generic row", () => {
    expect(open("lsp", { operation: "hover" })).toMatchObject({
      type: "tool_call",
      kind: "other",
      toolName: "lsp",
    });
    expect(open("constructor", {})).toMatchObject({ type: "tool_call", toolName: "constructor" });
    expect(openQwenTool({ name: "read_file" }, undefined, undefined)).toBeUndefined();
  });

  it.each([
    ["Output (stdout and stderr combined): 1 failed\nExit Code: 2\nSignal: (none)", 2],
    ["Command exited with code: 3", 3],
    ["PowerShell command exited with code 4.", 4],
    ["Exit code 5\n1 failed", 5],
  ])("reads the exit code from %j", (content, exitCode) => {
    const command = open("run_shell_command", { command: "npm test" });
    expect(finishQwenTool(command, { content }, undefined, "failed")).toMatchObject({
      status: "failed",
      exitCode,
      outputPreview: content,
    });
  });
});
