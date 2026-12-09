import type { Run, ThreadItem, TurnItem } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { formatWorked, isWorkItem, runSeconds, workSummary } from "./workLog";

function entry(item: TurnItem): ThreadItem {
  return { runId: "run-1", item };
}

function tool(id: string, kind: "read" | "search" | "fetch" | "web_search" | "mcp" | "other") {
  return entry({ id, type: "tool_call", status: "completed", toolName: "T", kind, title: id });
}

const COMMAND = entry({
  id: "c1",
  type: "command",
  status: "completed",
  command: "pnpm test",
  outputTruncated: false,
});

const EDIT = entry({
  id: "f1",
  type: "file_change",
  status: "completed",
  changes: [
    { path: "a.ts", kind: "modify" },
    { path: "b.ts", kind: "add" },
  ],
});

describe("isWorkItem", () => {
  it("folds tool calls, commands and file changes, and nothing else", () => {
    expect(isWorkItem(tool("t", "read").item)).toBe(true);
    expect(isWorkItem(COMMAND.item)).toBe(true);
    expect(isWorkItem(EDIT.item)).toBe(true);
    expect(
      isWorkItem({
        id: "a",
        type: "assistant_message",
        status: "completed",
        text: "",
        streaming: false,
      }),
    ).toBe(false);
    expect(isWorkItem({ id: "q", type: "request", status: "completed", requestId: "r" })).toBe(
      false,
    );
  });
});

describe("workSummary", () => {
  it("counts reads, commands and edited files, with the run's time in front", () => {
    const entries = [
      tool("r1", "read"),
      tool("r2", "read"),
      tool("r3", "read"),
      tool("r4", "read"),
      COMMAND,
      COMMAND,
      EDIT,
    ];
    expect(workSummary(entries, 42)).toBe(
      "Worked 42 seconds: read 4 files, ran 2 commands, edited 2 files",
    );
  });

  it("starts with a capital and names no time when the stretch is not the whole run", () => {
    expect(workSummary([tool("r1", "read"), COMMAND], null)).toBe("Read 1 file, ran 1 command");
  });

  it("words searches, page fetches and other tools in the singular and the plural", () => {
    expect(workSummary([tool("s1", "search")], null)).toBe("Searched once");
    expect(workSummary([tool("s1", "search"), tool("s2", "web_search")], null)).toBe(
      "Searched 2 times",
    );
    expect(workSummary([tool("f1", "fetch"), tool("m1", "mcp"), tool("o1", "other")], null)).toBe(
      "Fetched 1 page, used 2 tools",
    );
  });
});

describe("formatWorked", () => {
  it("speaks seconds, minutes and hours", () => {
    expect(formatWorked(1)).toBe("1 second");
    expect(formatWorked(42)).toBe("42 seconds");
    expect(formatWorked(90)).toBe("2 minutes");
    expect(formatWorked(3_600)).toBe("1 hour");
  });
});

describe("runSeconds", () => {
  const run: Run = {
    id: "run-1",
    threadId: "t1",
    ordinal: 1,
    status: "completed",
    input: { text: "go", attachments: [] },
    model: { model: "m" },
    mode: "ask",
    checkpointRef: null,
    failure: null,
    tokens: null,
    queuedAt: "2026-12-06T10:00:00.000Z",
    startedAt: "2026-12-06T10:00:01.000Z",
    endedAt: "2026-12-06T10:00:43.000Z",
  };

  it("is the whole seconds between start and end", () => {
    expect(runSeconds(run)).toBe(42);
  });

  it("is null while the run is going or has no clock", () => {
    expect(runSeconds({ ...run, endedAt: null })).toBeNull();
    expect(runSeconds({ ...run, startedAt: null })).toBeNull();
    expect(runSeconds({ ...run, endedAt: run.startedAt })).toBeNull();
  });
});
