import { describe, expect, it } from "vitest";

import { finishTool, isShellTool, openTool, toolResultStatus } from "./claudeTools.js";

describe("Claude tool mapping", () => {
  it("maps built-in and MCP tools to their corresponding item kinds", () => {
    const kinds = [
      ["Read", "read"],
      ["Grep", "search"],
      ["Glob", "search"],
      ["WebFetch", "fetch"],
      ["WebSearch", "web_search"],
      ["mcp__board__read", "mcp"],
      ["Other", "other"],
    ];
    for (const [name, kind] of kinds) {
      expect(openTool({ id: "tool-1", name, input: {} }, "parent")).toMatchObject({
        type: "tool_call",
        kind,
        parentItemId: "parent",
        status: "running",
      });
    }
    expect(openTool({ name: "Read" }, undefined)).toBeUndefined();
  });

  it("maps plan exits, notes, and subagents without copying unrelated tool data", () => {
    expect(
      openTool({ id: "plan-1", name: "ExitPlanMode", input: { plan: "A plan." } }, undefined),
    ).toMatchObject({ type: "proposed_plan", markdown: "A plan." });
    expect(
      openTool(
        {
          id: "todo-1",
          name: "TodoWrite",
          input: { todos: [{ content: "Work", status: "in_progress" }, { content: "Malformed" }] },
        },
        undefined,
      ),
    ).toMatchObject({ type: "todo_list", entries: [{ text: "Work", status: "in_progress" }] });
    expect(
      openTool(
        { id: "task-1", name: "Task", input: { description: "Review", subagent_type: "reviewer" } },
        undefined,
      ),
    ).toMatchObject({ type: "subagent", description: "Review", name: "reviewer" });
  });

  it.each(["Bash", "PowerShell"])("shows a %s call as a command with its exit code", (name) => {
    const command = "Remove-Item -Recurse -Force C:\\other";
    const open = openTool(
      { id: "shell-1", name, input: { command, description: "Clear the folder" } },
      undefined,
    );
    if (open === undefined) throw new Error("Expected a command item");
    expect(isShellTool(name)).toBe(true);
    expect(open).toMatchObject({ type: "command", command, status: "running" });
    expect(
      finishTool(open, { content: "Exit code 1\nAccess is denied.", is_error: true }, "", "failed"),
    ).toMatchObject({
      status: "failed",
      exitCode: 1,
      outputPreview: "Exit code 1\nAccess is denied.",
    });
    expect(finishTool(open, {}, { stdout: "gone", stderr: "" }, "completed")).toMatchObject({
      exitCode: 0,
      outputPreview: "gone",
    });
  });

  it("projects an edited file's structured patch and interrupted command metadata", () => {
    const edit = openTool(
      { id: "file-1", name: "MultiEdit", input: { file_path: "a.txt" } },
      undefined,
    );
    if (edit === undefined) throw new Error("Expected a file item");
    expect(
      finishTool(
        edit,
        {},
        {
          type: "update",
          filePath: "a.txt",
          structuredPatch: [
            { oldStart: 3, oldLines: 1, newStart: 3, newLines: 1, lines: ["-old", "+new"] },
          ],
        },
        "completed",
      ),
    ).toMatchObject({ changes: [{ diff: "--- a.txt\n+++ a.txt\n@@ -3,1 +3,1 @@\n-old\n+new\n" }] });
    expect(toolResultStatus({ is_error: true }, undefined, { interrupted: true }, false)).toBe(
      "interrupted",
    );
    expect(
      toolResultStatus(
        { is_error: true },
        { permission_decision: { decision: "reject" } },
        undefined,
        false,
      ),
    ).toBe("declined");
  });

  it("preserves source text in a file diff and data in a tool input preview", () => {
    const code = "interface Login { password: string; }";
    const write = openTool(
      { id: "file", name: "Write", input: { file_path: "login.ts" } },
      undefined,
    );
    if (write === undefined) throw new Error("Expected a file item");
    expect(
      finishTool(
        write,
        {},
        { type: "create", filePath: "login.ts", content: code + "\n" },
        "completed",
      ),
    ).toMatchObject({
      changes: [{ diff: "--- /dev/null\n+++ login.ts\n@@ -0,0 +1,1 @@\n+" + code + "\n" }],
    });
    const input = { password: "example", code };
    expect(openTool({ id: "tool", name: "mcp__fixture__preview", input }, undefined)).toMatchObject(
      { inputPreview: JSON.stringify(input) },
    );
  });
});
