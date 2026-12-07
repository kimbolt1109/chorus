import type { Run, ThreadItem, TurnItem } from "@chorus/core";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { RunBlock } from "./RunBlock";

const RUN: Run = {
  id: "run-1",
  threadId: "t1",
  ordinal: 1,
  status: "completed",
  input: { text: "do the thing", attachments: [] },
  model: { model: "opus-5.5" },
  mode: "ask",
  checkpointRef: null,
  failure: null,
  tokens: null,
  queuedAt: "2026-12-06T10:00:00.000Z",
  startedAt: "2026-12-06T10:00:01.000Z",
  endedAt: "2026-12-06T10:00:30.000Z",
};

function assistant(id: string, text: string, streaming = false): TurnItem {
  return { id, type: "assistant_message", status: "completed", text, streaming };
}

const TOOL: TurnItem = {
  id: "tool-1",
  type: "tool_call",
  status: "completed",
  toolName: "Read",
  kind: "read",
  title: "readme.ts",
};

const FAILED_TOOL: TurnItem = {
  id: "tool-2",
  type: "tool_call",
  status: "failed",
  toolName: "Search",
  kind: "search",
  title: "missing.ts",
};

function group(items: TurnItem[]): { run: Run; items: ThreadItem[] } {
  return { run: RUN, items: items.map((item) => ({ runId: RUN.id, item })) };
}

function mount(items: TurnItem[], toolDisplay: "all" | "hide_successful" | "hide_all" | "zen") {
  render(
    <RunBlock
      group={group(items)}
      threadId="t1"
      providers={undefined}
      fallbackProvider={undefined}
      requestsById={new Map()}
      runRequests={[]}
      busy={false}
      toolDisplay={toolDisplay}
      onRevert={vi.fn()}
      onStop={vi.fn()}
    />,
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("RunBlock tool display modes", () => {
  it("shows every tool row and both assistant messages by default", () => {
    mount([assistant("a1", "First draft"), TOOL, assistant("a2", "Final answer")], "all");
    expect(screen.getByText("readme.ts")).toBeTruthy();
    expect(screen.getByText("First draft")).toBeTruthy();
    expect(screen.getByText("Final answer")).toBeTruthy();
  });

  it("hides only completed tool rows in hide_successful", () => {
    mount(
      [assistant("a1", "First draft"), TOOL, FAILED_TOOL, assistant("a2", "Final")],
      "hide_successful",
    );
    expect(screen.queryByText("readme.ts")).toBeNull();
    expect(screen.getByText("missing.ts")).toBeTruthy();
    expect(screen.getByText("First draft")).toBeTruthy();
  });

  it("hides every tool row in hide_all", () => {
    mount([assistant("a1", "First draft"), TOOL, FAILED_TOOL], "hide_all");
    expect(screen.queryByText("readme.ts")).toBeNull();
    expect(screen.queryByText("missing.ts")).toBeNull();
    expect(screen.getByText("First draft")).toBeTruthy();
  });

  it("keeps only the final assistant message and errors in zen", () => {
    mount(
      [
        assistant("a1", "First draft"),
        TOOL,
        assistant("a2", "Final answer"),
        {
          id: "err-1",
          type: "error",
          status: "failed",
          failure: { class: "provider_error", message: "Rate limited", retryable: true },
        },
      ],
      "zen",
    );
    expect(screen.queryByText("First draft")).toBeNull();
    expect(screen.queryByText("readme.ts")).toBeNull();
    expect(screen.getByText("Final answer")).toBeTruthy();
    expect(screen.getByText("Rate limited")).toBeTruthy();
  });
});
