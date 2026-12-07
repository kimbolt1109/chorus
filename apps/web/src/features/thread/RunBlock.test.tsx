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

function group(items: TurnItem[], run: Run = RUN): { run: Run; items: ThreadItem[] } {
  return { run, items: items.map((item) => ({ runId: run.id, item })) };
}

function mount(
  items: TurnItem[],
  toolDisplay: "all" | "hide_successful" | "hide_all" | "zen",
  run: Run = RUN,
) {
  render(
    <RunBlock
      group={group(items, run)}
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

  it("keeps a proposed plan in zen alongside the final assistant message", () => {
    mount(
      [
        assistant("a1", "First draft"),
        TOOL,
        { id: "plan-1", type: "proposed_plan", status: "completed", markdown: "Ship the cache" },
        assistant("a2", "Final answer"),
      ],
      "zen",
    );
    expect(screen.getByRole("region", { name: "Proposed plan" })).toBeTruthy();
    expect(screen.getByText("Ship the cache")).toBeTruthy();
    expect(screen.getByText("Final answer")).toBeTruthy();
    expect(screen.queryByText("First draft")).toBeNull();
    expect(screen.queryByText("readme.ts")).toBeNull();
  });

  it("renders the run's own input as the user message when the adapter emitted no user item", () => {
    mount([assistant("a1", "Replay echo.")], "all");
    const region = screen.getByRole("region", { name: "You" });
    expect(region.textContent).toContain("do the thing");
    expect(region.querySelectorAll(".user-msg")).toHaveLength(1);
    expect(screen.getByText("Replay echo.")).toBeTruthy();
  });

  it("shows the user message first, before the agent's items", () => {
    mount([assistant("a1", "Replay echo.")], "all");
    const sections = [...document.querySelectorAll(".run > section")].map((node) =>
      node.getAttribute("aria-label"),
    );
    expect(sections).toEqual(["You", "Assistant"]);
  });

  it("renders a user_message item exactly once and never adds a copy from run.input", () => {
    mount(
      [
        {
          id: "u1",
          type: "user_message",
          status: "completed",
          text: "do the thing",
          attachments: [],
        },
        assistant("a1", "Done."),
      ],
      "all",
    );
    expect(screen.getAllByRole("region", { name: "You" })).toHaveLength(1);
    expect(screen.getAllByText("do the thing")).toHaveLength(1);
  });

  it("renders an attachment-only input", () => {
    const run: Run = {
      ...RUN,
      input: {
        text: "",
        attachments: [
          {
            id: "att-1",
            kind: "file",
            name: "notes.txt",
            mime: "text/plain",
            bytes: 2048,
            path: "C:/uploads/notes.txt",
          },
        ],
      },
    };
    mount([assistant("a1", "Read it.")], "all", run);
    const region = screen.getByRole("region", { name: "You" });
    expect(region.textContent).toContain("notes.txt");
    expect(region.querySelector(".user-msg")).toBeNull();
  });

  it("renders no user message for a run with an empty input and no user item", () => {
    mount([assistant("a1", "Hello.")], "all", { ...RUN, input: { text: "  ", attachments: [] } });
    expect(screen.queryByRole("region", { name: "You" })).toBeNull();
  });

  it("keeps the user message in zen and hide_all modes", () => {
    mount([assistant("a1", "Final.")], "zen");
    expect(screen.getByRole("region", { name: "You" })).toBeTruthy();
    cleanup();
    mount([assistant("a1", "Final.")], "hide_all");
    expect(screen.getByRole("region", { name: "You" })).toBeTruthy();
  });
});
