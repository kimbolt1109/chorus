import type { ThreadItem, TurnItem } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { isToolItem, visibleAgentItems } from "./toolDisplay";

function entry(item: TurnItem): ThreadItem {
  return { runId: "run-1", item };
}

function assistant(id: string, text: string): TurnItem {
  return { id, type: "assistant_message", status: "completed", text, streaming: false };
}

const PLAN: TurnItem = {
  id: "plan-1",
  type: "proposed_plan",
  status: "completed",
  markdown: "1. Add the cache\n2. Test it",
};

const TOOL: TurnItem = {
  id: "tool-1",
  type: "tool_call",
  status: "completed",
  toolName: "Read",
  kind: "read",
  title: "readme.ts",
};

const COMMAND: TurnItem = {
  id: "cmd-1",
  type: "command",
  status: "completed",
  command: "pnpm test",
  outputTruncated: false,
};

const REASONING: TurnItem = {
  id: "think-1",
  type: "reasoning",
  status: "completed",
  text: "thinking",
  streaming: false,
};

const ERROR: TurnItem = {
  id: "err-1",
  type: "error",
  status: "failed",
  failure: { class: "provider_error", message: "Rate limited", retryable: true },
};

function ids(items: readonly ThreadItem[]): string[] {
  return items.map((candidate) => candidate.item.id);
}

describe("visibleAgentItems in zen", () => {
  it("keeps a proposed plan next to the final assistant message", () => {
    const items = [
      entry(assistant("a1", "Draft")),
      entry(TOOL),
      entry(PLAN),
      entry(REASONING),
      entry(assistant("a2", "Final answer")),
    ];
    expect(ids(visibleAgentItems(items, "zen"))).toEqual(["plan-1", "a2"]);
  });

  it("keeps the last assistant message that has text when an empty one follows it", () => {
    const items = [
      entry(assistant("a1", "Real answer")),
      entry(COMMAND),
      entry(assistant("a2", "   ")),
    ];
    expect(ids(visibleAgentItems(items, "zen"))).toEqual(["a1"]);
  });

  it("falls back to the last assistant message when none has text", () => {
    const items = [entry(assistant("a1", "")), entry(TOOL), entry(assistant("a2", ""))];
    expect(ids(visibleAgentItems(items, "zen"))).toEqual(["a2"]);
  });

  it("still keeps errors and notices, and drops tool rows and reasoning", () => {
    const notice: TurnItem = {
      id: "note-1",
      type: "notice",
      status: "completed",
      level: "info",
      text: "Heads up",
    };
    const items = [entry(TOOL), entry(COMMAND), entry(REASONING), entry(notice), entry(ERROR)];
    expect(ids(visibleAgentItems(items, "zen"))).toEqual(["note-1", "err-1"]);
  });
});

describe("a message the person sent during the turn", () => {
  it("is shown in every mode", () => {
    const steer: TurnItem = {
      id: "u2",
      type: "user_message",
      status: "completed",
      text: "use src/new",
      attachments: [],
    };
    for (const mode of ["all", "hide_successful", "hide_all", "zen"] as const) {
      expect(ids(visibleAgentItems([entry(TOOL), entry(steer)], mode))).toContain("u2");
    }
  });
});

describe("visibleAgentItems in the other modes", () => {
  const items = [
    entry(assistant("a1", "Hello")),
    entry(TOOL),
    entry({ ...COMMAND, id: "cmd-failed", status: "failed" }),
    entry(PLAN),
  ];

  it("shows everything in all", () => {
    expect(ids(visibleAgentItems(items, "all"))).toEqual(["a1", "tool-1", "cmd-failed", "plan-1"]);
  });

  it("hides only completed tool rows in hide_successful", () => {
    expect(ids(visibleAgentItems(items, "hide_successful"))).toEqual([
      "a1",
      "cmd-failed",
      "plan-1",
    ]);
  });

  it("hides every tool row in hide_all but keeps the plan", () => {
    expect(ids(visibleAgentItems(items, "hide_all"))).toEqual(["a1", "plan-1"]);
  });
});

describe("isToolItem", () => {
  it("counts tool calls, commands and file changes only", () => {
    expect(isToolItem(TOOL)).toBe(true);
    expect(isToolItem(COMMAND)).toBe(true);
    expect(isToolItem(PLAN)).toBe(false);
    expect(isToolItem(assistant("a1", "x"))).toBe(false);
  });
});
