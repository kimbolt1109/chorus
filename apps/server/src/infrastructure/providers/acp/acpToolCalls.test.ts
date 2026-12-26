import { describe, expect, it } from "vitest";

import type { ToolCallRecord } from "@/infrastructure/providers/acp/acpMessages.js";
import {
  contentText,
  diffEntries,
  genericToolFacts,
  locationPaths,
  mergeToolCall,
  normalizeToolPath,
  readExitCode,
  toolCallItem,
  toolCallStatus,
} from "@/infrastructure/providers/acp/acpToolCalls.js";

function record(fields: Partial<ToolCallRecord> & { toolCallId?: string } = {}): ToolCallRecord {
  return { toolCallId: "t1", ...fields };
}

describe("genericToolFacts", () => {
  it("reads the command, the exit code and the paths from the standard fields", () => {
    expect(
      genericToolFacts(
        record({
          title: "ls",
          rawInput: { command: ["ls", "-la"], file_path: "a.txt" },
          rawOutput: { exit_code: 2 },
        }),
      ),
    ).toEqual({
      toolName: "ls",
      isMcp: false,
      command: "ls -la",
      exitCode: 2,
      paths: ["a.txt"],
    });
  });

  it("names the tool from name, then title, then kind, then a default", () => {
    expect(genericToolFacts(record({ name: "n", title: "t" })).toolName).toBe("n");
    expect(genericToolFacts(record({ title: "t", kind: "read" })).toolName).toBe("t");
    expect(genericToolFacts(record({ kind: "read" })).toolName).toBe("read");
    expect(genericToolFacts(record()).toolName).toBe("tool");
  });
});

describe("readExitCode", () => {
  it("accepts exit_code and exitCode integers only", () => {
    expect(readExitCode({ exit_code: 0 })).toBe(0);
    expect(readExitCode({ exitCode: 7 })).toBe(7);
    expect(readExitCode({ exit_code: "1" })).toBeUndefined();
    expect(readExitCode({ exit_code: 1.5 })).toBeUndefined();
    expect(readExitCode("text")).toBeUndefined();
  });
});

describe("toolCallStatus", () => {
  it("maps ACP statuses to item statuses", () => {
    const facts = genericToolFacts(record());
    expect(toolCallStatus(record({ status: "pending" }), facts)).toBe("pending");
    expect(toolCallStatus(record({ status: "in_progress" }), facts)).toBe("running");
    expect(toolCallStatus(record({}), facts)).toBe("running");
    expect(toolCallStatus(record({ status: "completed" }), facts)).toBe("completed");
    expect(toolCallStatus(record({ status: "failed" }), facts)).toBe("failed");
  });

  it("fails a completed call whose exit code is not zero", () => {
    const failing = record({ status: "completed", rawOutput: { exit_code: 1 } });
    expect(toolCallStatus(failing, genericToolFacts(failing))).toBe("failed");
    const fine = record({ status: "completed", rawOutput: { exit_code: 0 } });
    expect(toolCallStatus(fine, genericToolFacts(fine))).toBe("completed");
  });
});

describe("toolCallItem", () => {
  it("turns an execute call into a command item with its output and exit code", () => {
    const call = record({
      kind: "execute",
      status: "completed",
      title: "node --version",
      rawInput: { command: "node --version" },
      rawOutput: { exit_code: 0 },
      content: [{ type: "content", content: { type: "text", text: "v24.17.0\n" } }],
    });
    expect(toolCallItem(call, genericToolFacts(call))).toEqual({
      id: "t1",
      status: "completed",
      type: "command",
      command: "node --version",
      exitCode: 0,
      outputPreview: "v24.17.0\n",
      outputTruncated: false,
    });
  });

  it("keeps only the tail of a very long command output and marks it truncated", () => {
    const call = record({
      kind: "execute",
      content: [{ type: "content", content: { type: "text", text: `${"a".repeat(20_000)}END` } }],
    });
    const item = toolCallItem(call, genericToolFacts(call));
    expect(item).toMatchObject({ type: "command", outputTruncated: true });
    expect(item.type === "command" && item.outputPreview?.length).toBe(16_384);
    expect(item.type === "command" && item.outputPreview?.endsWith("END")).toBe(true);
  });

  it("turns an edit with a diff into a file_change with a unified diff", () => {
    const call = record({
      kind: "edit",
      status: "completed",
      content: [{ type: "diff", path: "/C:/lab/agy/hello.txt", newText: "hi" }],
    });
    const item = toolCallItem(call, genericToolFacts(call));
    expect(item).toMatchObject({
      type: "file_change",
      status: "completed",
      changes: [{ path: "C:\\lab\\agy\\hello.txt", kind: "add" }],
    });
    expect(item.type === "file_change" && item.changes[0]?.diff).toContain("+hi");
  });

  it("shows the changed line of an edit that carries the whole file", () => {
    const lines = Array.from({ length: 3000 }, (_, index) => `${index} ${"x".repeat(45)}`);
    const oldText = lines.join("\n") + "\n";
    lines[1499] = "the new line";
    const call = record({
      kind: "edit",
      status: "completed",
      content: [{ type: "diff", path: "big.ts", oldText, newText: lines.join("\n") + "\n" }],
    });
    const item = toolCallItem(call, genericToolFacts(call));
    const change = item.type === "file_change" ? item.changes[0] : undefined;
    expect(change?.diff).toContain("@@ -1497,7 +1497,7 @@");
    expect(change?.diff?.match(/^[-+][^-+].*$/gm)).toEqual([
      `-1499 ${"x".repeat(45)}`,
      "+the new line",
    ]);
    expect(change).not.toHaveProperty("diffTruncated");
  });

  it.each([
    [{ content: [{ type: "content", content: { type: "text", text: "Could not find it" } }] }],
    [{ rawOutput: "Could not find it" }],
    [{ rawOutput: { error: "Could not find it", metadata: {} } }],
    [{ rawOutput: { error: { message: "Could not find it" } } }],
    [{ content: [], rawOutput: { output: "Could not find it" } }],
  ])("keeps the reason an edit failed, from %j", (answer) => {
    const call = record({ kind: "edit", locations: [{ path: "a.ts" }], ...answer });
    const failed = { ...call, status: "failed" };
    expect(toolCallItem(failed, genericToolFacts(failed))).toEqual({
      id: "t1",
      status: "failed",
      type: "file_change",
      changes: [{ path: "a.ts", kind: "modify" }],
      failure: "Could not find it",
    });
    const done = { ...call, status: "completed" };
    expect(toolCallItem(done, genericToolFacts(done))).not.toHaveProperty("failure");
  });

  it("names an image instead of showing its data", () => {
    const data = "A".repeat(4096);
    const image = { type: "content", content: { type: "image", data, mimeType: "image/png" } };
    const attachments = [{ type: "file", mime: "image/png", url: `data:image/png;base64,${data}` }];
    const read = record({ kind: "read", content: [image] });
    expect(toolCallItem(read, genericToolFacts(read))).toMatchObject({
      resultPreview: "[image/png, 3 KB]",
    });
    const attached = record({ kind: "read", rawOutput: { output: "ok", attachments } });
    const item = toolCallItem(attached, genericToolFacts(attached));
    expect(item.type === "tool_call" && item.resultPreview).toBe(
      '{"output":"ok","attachments":[{"type":"file","mime":"image/png","url":"[image/png, 3 KB]"}]}',
    );
  });

  it("marks a diff that had to be cut", () => {
    const newText = "line\n".repeat(100_000);
    const call = record({ kind: "edit", content: [{ type: "diff", path: "big.txt", newText }] });
    expect(toolCallItem(call, genericToolFacts(call))).toMatchObject({
      changes: [{ kind: "add", diffTruncated: true }],
    });
  });

  it("marks an edit with old text as modify and a delete call as delete", () => {
    const edit = record({
      kind: "edit",
      content: [{ type: "diff", path: "a.txt", oldText: "old", newText: "new" }],
    });
    const modified = toolCallItem(edit, genericToolFacts(edit));
    expect(modified.type === "file_change" && modified.changes[0]?.kind).toBe("modify");
    const removal = record({ kind: "delete", locations: [{ path: "gone.txt" }] });
    expect(toolCallItem(removal, genericToolFacts(removal))).toMatchObject({
      changes: [{ path: "gone.txt", kind: "delete" }],
    });
  });

  it("describes a move as a rename with the new path", () => {
    const call = record({ kind: "move", locations: [{ path: "a.txt" }, { path: "b.txt" }] });
    expect(toolCallItem(call, genericToolFacts(call))).toMatchObject({
      changes: [{ path: "a.txt", kind: "rename", movePath: "b.txt" }],
    });
  });

  it("takes an edit's files from the locations when the agent sent no diff", () => {
    const call = record({ kind: "edit", locations: [{ path: "/C:/a%20b/c.txt" }] });
    expect(toolCallItem(call, genericToolFacts(call))).toMatchObject({
      changes: [{ path: "C:\\a b\\c.txt", kind: "modify" }],
    });
  });

  it.each([
    ["read", "read"],
    ["search", "search"],
    ["fetch", "fetch"],
    ["think", "other"],
    [undefined, "other"],
  ])("turns a %s call into a tool_call of kind %s", (kind, expected) => {
    const call = record({ ...(kind === undefined ? {} : { kind }), title: "Look" });
    expect(toolCallItem(call, genericToolFacts(call))).toMatchObject({
      type: "tool_call",
      kind: expected,
      title: "Look",
    });
  });

  it.each([
    ["read", { filePath: "/C:/lab/src/a.ts", offset: 5, limit: 2 }, "src\\a.ts lines 5-6"],
    ["search", { pattern: "TODO", path: "C:\\lab\\src" }, "TODO in src"],
    ["fetch", { url: "https://example.com" }, "https://example.com"],
    ["read", {}, "grep"],
    ["other", { path: "C:\\lab\\src" }, "grep"],
  ])("titles a %s call %j with its target", (kind, rawInput, title) => {
    const call = record({ kind, title: "grep", rawInput });
    expect(toolCallItem(call, genericToolFacts(call), "C:\\lab")).toMatchObject({ title });
  });

  it("titles an MCP call with its first short argument, or as the agent does", () => {
    const call = record({ title: "MCP Tool create_issue", rawInput: { title: "A bug" } });
    const facts = { ...genericToolFacts(call), isMcp: true, toolName: "create_issue" };
    expect(toolCallItem(call, facts)).toMatchObject({ title: "create_issue: A bug" });
    expect(toolCallItem({ ...call, rawInput: {} }, facts)).toMatchObject({
      title: "MCP Tool create_issue",
    });
  });

  it("previews the input and prefers the content text as the result", () => {
    const call = record({
      kind: "read",
      rawInput: { path: "a" },
      rawOutput: { ignored: true },
      content: [{ type: "content", content: { type: "text", text: "file body" } }],
    });
    expect(toolCallItem(call, genericToolFacts(call))).toMatchObject({
      inputPreview: `{"path":"a"}`,
      resultPreview: "file body",
    });
  });

  it("keeps the start of a long result and marks it as cut", () => {
    const text = `first line\n${"x".repeat(20_000)}`;
    const content = [{ type: "content", content: { type: "text", text } }];
    for (const result of [{ content }, { rawOutput: text }]) {
      const call = record({ kind: "read", status: "completed", ...result });
      expect(toolCallItem(call, genericToolFacts(call))).toMatchObject({
        resultPreview: text.slice(0, 16_384),
        resultTruncated: true,
      });
    }
  });

  it("uses a flavor's isMcp flag to report an mcp tool", () => {
    const call = record({ kind: "execute", title: "MCP Tool report" });
    const facts = { ...genericToolFacts(call), isMcp: true, toolName: "report" };
    expect(toolCallItem(call, facts)).toMatchObject({ type: "tool_call", kind: "mcp" });
  });
});

describe("paths and diffs", () => {
  it("normalises the shapes agy uses for one file", () => {
    expect(normalizeToolPath("C:\\lab\\agy\\hello.txt")).toBe("C:\\lab\\agy\\hello.txt");
    expect(normalizeToolPath("/C:/lab/agy/hello.txt")).toBe("C:\\lab\\agy\\hello.txt");
    expect(normalizeToolPath("/C:/Side%20projects/x")).toBe("C:\\Side projects\\x");
    expect(normalizeToolPath("/home/me/a.txt")).toBe("/home/me/a.txt");
    expect(normalizeToolPath("/tmp/100%E0%A4%A")).toBe("/tmp/100%E0%A4%A");
  });

  it("lists only well-formed locations", () => {
    expect(
      locationPaths(record({ locations: [{ path: "a" }, { nope: 1 }, "x", { path: 3 }] })),
    ).toEqual(["a"]);
  });

  it("lists only diff entries that carry a path and new text", () => {
    expect(
      diffEntries([
        { type: "diff", path: "a", newText: "x" },
        { type: "diff", path: "b" },
        { type: "content", content: {} },
        "junk",
      ]),
    ).toEqual([{ path: "a", oldText: null, newText: "x" }]);
    expect(diffEntries(undefined)).toEqual([]);
  });

  it("joins the text parts of a call's content", () => {
    expect(
      contentText([
        { type: "content", content: { type: "text", text: "a" } },
        { type: "content", content: { type: "image" } },
        { type: "content", content: { type: "text", text: "b" } },
      ]),
    ).toBe("ab");
  });
});

describe("mergeToolCall", () => {
  it("lets a later update override fields of the earlier call but keep the rest", () => {
    const merged = mergeToolCall(
      record({ kind: "execute", status: "in_progress", title: "ls" }),
      record({ status: "completed" }),
    );
    expect(merged).toMatchObject({ kind: "execute", status: "completed", title: "ls" });
  });
});
