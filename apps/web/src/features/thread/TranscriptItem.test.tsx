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

const CUT = "Showing part of the output";

function show(item: TurnItem, step = false) {
  render(<TranscriptItem item={item} threadId="t1" step={step} />);
}

describe("TranscriptItem tool row", () => {
  const READ: Extract<TurnItem, { type: "tool_call" }> = {
    id: "read-1",
    type: "tool_call",
    status: "failed",
    toolName: "Read",
    kind: "read",
    title: "src/a.ts, lines 1-40",
    inputPreview: '{"file_path":"src/a.ts","limit":40}',
    resultPreview: "export const a = 1;",
  };
  const bodyText = () => document.querySelector(".tool__body")?.textContent ?? "";

  it("names its target and shows what was asked above what came back", () => {
    show(READ);

    expect(document.querySelector(".tool__verb")?.textContent).toBe("Read");
    expect(document.querySelector(".tool__target")?.textContent).toBe("src/a.ts, lines 1-40");
    expect(
      [...document.querySelectorAll(".tool__body pre")].map((node) => node.textContent),
    ).toEqual([READ.inputPreview, READ.resultPreview]);
    expect(bodyText()).not.toContain(CUT);
  });

  it("says when part of the result was left out", () => {
    show({ ...READ, resultTruncated: true });
    expect(bodyText()).toContain(CUT);
  });

  it("does not repeat the tool's name when an older item has no other title", () => {
    show({ ...READ, title: "Read" });
    expect(document.querySelector(".tool__row")?.textContent).toBe("ReadFailed");
  });

  it("has nothing to open when there is neither input nor result", () => {
    show({ ...READ, inputPreview: undefined, resultPreview: undefined });
    expect(document.querySelector("details")).toBeNull();
  });
});

describe("TranscriptItem command", () => {
  it("says when part of its output was left out", () => {
    const command: TurnItem = {
      id: "cmd-1",
      type: "command",
      status: "completed",
      command: "pnpm test",
      exitCode: 1,
      outputPreview: "1 failed",
      outputTruncated: true,
    };
    show(command);
    expect(screen.getByText(CUT)).toBeTruthy();
    cleanup();
    show({ ...command, outputTruncated: false });
    expect(screen.queryByText(CUT)).toBeNull();
  });
});

describe("TranscriptItem file change", () => {
  const EDIT: Extract<TurnItem, { type: "file_change" }> = {
    id: "edit-1",
    type: "file_change",
    status: "failed",
    changes: [{ path: "src/a.ts", kind: "modify" }],
    failure: "String to replace not found",
  };

  it.each([true, false])("shows why an edit failed (as a step: %s)", (step) => {
    show(EDIT, step);
    expect(screen.getByText("String to replace not found")).toBeTruthy();
    expect(screen.getByText("Failed")).toBeTruthy();
  });

  it("says when a diff leaves part of the change out", () => {
    const change = { path: "src/a.ts", kind: "modify" as const, diff: "+a\n-b" };
    show({
      ...EDIT,
      status: "completed",
      failure: undefined,
      changes: [change, { ...change, path: "src/b.ts", diffTruncated: true }],
    });
    expect(screen.getAllByText(CUT)).toHaveLength(1);
  });
});
