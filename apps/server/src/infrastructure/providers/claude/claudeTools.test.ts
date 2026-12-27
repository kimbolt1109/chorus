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

  it.each([
    ["a command that worked and printed such a line", "Exit code 3", "completed", 0],
    ["a line further down in a failed command", "Exit code 4\nExit code 9\nerr", "failed", 4],
    ["a failure without a code", "Timed out.\nExit code 9", "failed", undefined],
  ] as const)("takes no exit code from the output of %s", (_what, content, status, exitCode) => {
    const open = openTool({ id: "shell-1", name: "Bash", input: { command: "x" } }, undefined);
    if (open === undefined) throw new Error("Expected a command item");

    expect(finishTool(open, { content }, "", status)).toMatchObject({ status, exitCode });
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

  it.each(["failed", "declined"] as const)("keeps the reason an edit was %s", (status) => {
    const edit = openTool({ id: "e", name: "Edit", input: { file_path: "a.ts" } }, undefined);
    if (edit === undefined) throw new Error("Expected a file item");
    const reason = "String to replace not found in file.";
    const result = { is_error: true, content: `<tool_use_error>${reason}</tool_use_error>` };
    expect(finishTool(edit, result, `Error: ${reason}`, status)).toEqual({
      id: "e",
      type: "file_change",
      status,
      changes: [{ path: "a.ts", kind: "modify" }],
      failure: reason,
    });
    expect(finishTool(edit, { content: "Done" }, undefined, "completed")).not.toHaveProperty(
      "failure",
    );
  });

  it.each([
    ["Read", { file_path: "C:\\lab\\src\\a.ts", offset: 5, limit: 2 }, "src\\a.ts lines 5-6"],
    ["Grep", { pattern: "TODO", path: "C:\\lab\\src" }, "TODO in src"],
    ["Glob", { pattern: "**/*.md" }, "**/*.md"],
    ["WebFetch", { url: "https://example.com", prompt: "Read it" }, "https://example.com"],
    ["WebSearch", { query: "zod unions" }, "zod unions"],
    ["mcp__github__create_issue", { title: "A bug" }, "github create_issue: A bug"],
    ["mcp__claude_ai_Gmail__list_labels", {}, "claude_ai_Gmail list_labels"],
    ["Read", {}, "Read"],
    ["Skill", { description: "Load a skill" }, "Load a skill"],
    ["Skill", {}, "Skill"],
  ])("titles %s %j with its target", (name, input, title) => {
    expect(openTool({ id: "t", name, input }, undefined, "C:\\lab")).toMatchObject({
      type: "tool_call",
      toolName: name,
      title,
    });
  });

  it("names an image a tool returned instead of dropping it", () => {
    const read = openTool({ id: "r", name: "Read", input: { file_path: "a.png" } }, undefined);
    if (read === undefined) throw new Error("Expected a tool item");
    const source = { type: "base64", media_type: "image/png", data: "A".repeat(4096) };
    expect(
      finishTool(read, { content: [{ type: "image", source }] }, undefined, "completed"),
    ).toMatchObject({ resultPreview: "[image/png, 3 KB]" });
  });

  it("keeps the start of a long read, the end of a long command, and marks both as cut", () => {
    const text = `first line\n${"x".repeat(20_000)}\nlast line`;
    const read = openTool({ id: "r", name: "Read", input: { file_path: "a.ts" } }, undefined);
    const shell = openTool({ id: "c", name: "Bash", input: { command: "cat a.ts" } }, undefined);
    if (read === undefined || shell === undefined) throw new Error("Expected two items");
    expect(finishTool(read, { content: text }, undefined, "completed")).toMatchObject({
      resultPreview: text.slice(0, 16_384),
      resultTruncated: true,
    });
    expect(finishTool(shell, { content: text }, undefined, "completed")).toMatchObject({
      outputPreview: text.slice(-16_384),
      outputTruncated: true,
    });
    expect(finishTool(read, { content: "all" }, undefined, "completed")).not.toHaveProperty(
      "resultTruncated",
    );
  });

  it.each([
    ["create", { type: "create", content: "line of text\n".repeat(80_000) }],
    [
      "update",
      {
        type: "update",
        structuredPatch: [
          {
            oldStart: 1,
            oldLines: 40_000,
            newStart: 1,
            newLines: 40_000,
            lines: [
              ...Array.from({ length: 40_000 }, () => "-an old line"),
              ...Array.from({ length: 40_000 }, () => "+a new line"),
            ],
          },
        ],
      },
    ],
  ])("limits the diff of a very large %s", (_kind, payload) => {
    const write = openTool({ id: "w", name: "Write", input: { file_path: "b.txt" } }, undefined);
    if (write === undefined) throw new Error("Expected a file item");
    const done = finishTool(write, {}, { filePath: "b.txt", ...payload }, "completed");
    const change = done.type === "file_change" ? done.changes[0] : undefined;
    expect(change?.diffTruncated).toBe(true);
    expect(change?.diff?.length).toBeLessThanOrEqual(200_000);
    expect(change?.diff).toMatch(/^\+(line of text|a new line)$/m);
    expect(change?.diff).toMatch(/ added lines left out\n/);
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
