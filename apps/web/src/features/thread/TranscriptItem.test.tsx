import type { ThreadItem, TurnItem } from "@chorus/core";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { TranscriptItem } from "./TranscriptItem";

const SUBAGENT: TurnItem = {
  id: "sub-1",
  type: "subagent",
  status: "completed",
  name: "explorer",
  description: "Scan event callers",
  summary: "Found 3 callers",
};

const NESTED_TOOL: TurnItem = {
  id: "sub-tool-1",
  type: "tool_call",
  status: "completed",
  parentItemId: "sub-1",
  toolName: "Read",
  kind: "read",
  title: "nested-only.ts",
};

const NESTED_REASONING: TurnItem = {
  id: "sub-think-1",
  type: "reasoning",
  status: "completed",
  parentItemId: "sub-1",
  text: "private chain of thought",
  streaming: false,
};

function mount(item: TurnItem, items: TurnItem[], toolDisplay: "all" | "hide_all") {
  const allItems: ThreadItem[] = items.map((entry) => ({ runId: "run-1", item: entry }));
  render(
    <TranscriptItem
      item={item}
      allItems={allItems}
      threadId="t1"
      standaloneTool
      toolDisplay={toolDisplay}
    />,
  );
}

afterEach(cleanup);

describe("TranscriptItem nested subagent", () => {
  it("renders nested tool rows and reasoning inside the subagent body", () => {
    mount(SUBAGENT, [SUBAGENT, NESTED_TOOL, NESTED_REASONING], "all");
    expect(screen.getByText("nested-only.ts")).toBeTruthy();
    expect(document.querySelector("pre.snippet--reasoning")?.textContent).toBe(
      "private chain of thought",
    );
  });

  it("hides nested tool rows but keeps reasoning when tools are hidden", () => {
    mount(SUBAGENT, [SUBAGENT, NESTED_TOOL, NESTED_REASONING], "hide_all");
    expect(screen.queryByText("nested-only.ts")).toBeNull();
    expect(document.querySelector("pre.snippet--reasoning")?.textContent).toBe(
      "private chain of thought",
    );
  });

  it("does not repeat a nested child outside its subagent", () => {
    mount(SUBAGENT, [SUBAGENT, NESTED_TOOL], "all");
    expect(screen.getAllByText("nested-only.ts")).toHaveLength(1);
  });
});
