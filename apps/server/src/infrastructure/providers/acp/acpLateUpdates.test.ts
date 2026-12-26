import type { TurnItem } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { finishedRecord } from "@/infrastructure/providers/acp/acpLateUpdates.js";
import type { ToolCallRecord } from "@/infrastructure/providers/acp/acpMessages.js";
import { genericToolFacts } from "@/infrastructure/providers/acp/acpToolCalls.js";
import { TurnLedger } from "@/infrastructure/providers/acp/acpTurn.js";
import { normalizeAgyToolCall } from "@/infrastructure/providers/acp/agyFlavor.js";

function ledger(normalize = genericToolFacts) {
  const emitted: TurnItem[] = [];
  const records: ToolCallRecord[] = [];
  const turn = new TurnLedger({
    emit: (item) => emitted.push(item),
    newId: () => "new",
    normalizeToolCall: (record) => {
      records.push(record);
      return normalize(record);
    },
    usageEndsReply: false,
    onIgnored: () => undefined,
  });
  return {
    records,
    update: (fields: Record<string, unknown>) => {
      turn.applyUpdate({ sessionUpdate: "tool_call_update", toolCallId: "t1", ...fields });
      return emitted.at(-1);
    },
  };
}

function text(value: string) {
  return [{ type: "content", content: { type: "text", text: value } }];
}

describe("updates to a finished ACP tool call", () => {
  it("keeps only what identifies the call once it has finished", () => {
    expect(
      finishedRecord({
        toolCallId: "t1",
        title: "Read",
        name: "read",
        kind: "read",
        status: "completed",
        rawInput: { path: "a.ts" },
        rawOutput: { output: "body" },
        content: text("body"),
        locations: [{ path: "a.ts" }],
      }),
    ).toEqual({
      toolCallId: "t1",
      title: "Read",
      name: "read",
      kind: "read",
      status: "completed",
    });
  });

  it.each([
    [{ kind: "read", rawInput: { path: "a.ts" }, content: text("x".repeat(20_000)) }],
    [{ kind: "execute", rawInput: { command: "npm test" }, rawOutput: { exit_code: 1 } }],
    [{ kind: "execute", rawInput: { command: "npm test" }, content: text("ok") }],
    [{ kind: "edit", content: [{ type: "diff", path: "a.ts", oldText: "a", newText: "b" }] }],
  ])("leaves a finished call as it was shown when nothing new arrives: %#", (call) => {
    const { update } = ledger();
    update({ title: "tool", ...call, status: "in_progress" });
    const finished = update({ status: "completed" });
    expect(update({ status: "completed" })).toEqual(finished);
    expect(update({ title: "tool" })).toEqual(finished);
    expect(update({ kind: call.kind })).toEqual(finished);
  });

  it("shows a result that arrives after the call finished", () => {
    const { update } = ledger();
    update({ title: "read", kind: "read", rawInput: { path: "a.ts" }, status: "completed" });
    expect(update({ content: text("body") })).toEqual({
      id: "t1",
      type: "tool_call",
      status: "completed",
      kind: "read",
      toolName: "read",
      title: "a.ts",
      inputPreview: '{"path":"a.ts"}',
      resultPreview: "body",
    });
  });

  it("does not keep the cut mark of a result that a shorter one replaces", () => {
    const { update } = ledger();
    update({ kind: "read", content: text("x".repeat(20_000)), status: "completed" });
    expect(update({ content: text("short") })).toMatchObject({
      resultPreview: "short",
      resultTruncated: undefined,
    });
  });

  it("keeps the diff and adds the reason when an edit fails late", () => {
    const { update } = ledger();
    const content = [{ type: "diff", path: "a.ts", oldText: "a\n", newText: "b\n" }];
    const done = update({ kind: "edit", content, status: "completed" });
    expect(update({ status: "failed", rawOutput: "Disk is full" })).toEqual({
      ...done,
      status: "failed",
      failure: "Disk is full",
    });
  });

  it("shows the exit code and output that follow a finished command", () => {
    const { update } = ledger();
    update({ kind: "execute", rawInput: { command: "npm test" }, status: "completed" });
    expect(update({ rawOutput: { exit_code: 2 }, content: text("1 failed") })).toMatchObject({
      type: "command",
      command: "npm test",
      status: "failed",
      exitCode: 2,
      outputPreview: "1 failed",
    });
  });

  it("shows the late result of a call that only its input named as MCP", () => {
    const { update } = ledger(normalizeAgyToolCall);
    const done = update({
      kind: "execute",
      title: "call_mcp_tool",
      rawInput: {
        ServerName: "github",
        ToolName: "create_issue",
        Arguments: { title: "A bug" },
      },
      status: "completed",
    });
    expect(done).toMatchObject({ kind: "mcp", toolName: "github.create_issue" });
    expect(update({ content: text("issue 5 created") })).toEqual({
      ...done,
      resultPreview: "issue 5 created",
    });
  });

  it("lets go of the input and output of a call that has finished", () => {
    const { records, update } = ledger();
    const rawInput = { path: "a.ts" };
    update({ title: "read", kind: "read", rawInput, status: "in_progress" });
    update({ status: "completed", content: text("body"), rawOutput: { output: "body" } });
    expect(records.at(-1)).toMatchObject({ rawInput, content: text("body") });
    update({ status: "completed" });
    expect(records.at(-1)).toEqual({
      sessionUpdate: "tool_call_update",
      toolCallId: "t1",
      title: "read",
      kind: "read",
      status: "completed",
    });
  });

  it("keeps the call's details when the agent opens it again", () => {
    const { update } = ledger();
    update({ kind: "execute", rawInput: { command: "npm test" }, status: "completed" });
    update({ status: "in_progress" });
    expect(update({ status: "completed" })).toMatchObject({ command: "npm test" });
  });
});
