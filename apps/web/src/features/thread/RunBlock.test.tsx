import type { RequestState, Run, ThreadItem, TurnItem } from "@chorus/core";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { RunBlock } from "./RunBlock";
import type { RunGroup } from "./transcript";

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

function group(items: TurnItem[], run: Run, requests: RequestState[]): RunGroup {
  return { run, items: items.map((item): ThreadItem => ({ runId: run.id, item })), requests };
}

function mount(
  items: TurnItem[],
  toolDisplay: "all" | "hide_successful" | "hide_all" | "zen",
  run: Run = RUN,
  requests: RequestState[] = [],
) {
  render(
    <RunBlock
      group={group(items, run, requests)}
      threadId="t1"
      providers={undefined}
      fallbackProvider={undefined}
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

  it("leaves out the repeated input also when a notice came before it", () => {
    const notice: TurnItem = {
      id: "n1",
      type: "notice",
      status: "completed",
      level: "info",
      text: "The model was changed.",
    };
    const echo: TurnItem = {
      id: "u1",
      type: "user_message",
      status: "completed",
      text: "do the thing",
      attachments: [],
    };
    mount([notice, echo, assistant("a1", "Done.")], "all");
    expect(screen.getAllByText("do the thing")).toHaveLength(1);
    expect(screen.getByText("The model was changed.")).toBeTruthy();
  });

  const STEER: TurnItem = {
    id: "u2",
    type: "user_message",
    status: "completed",
    text: "NOT src/old, use src/new",
    attachments: [],
  };
  const order = () =>
    [...document.querySelectorAll(".user-msg, .prose, .worklog")].map((node) => node.textContent);

  it("shows a message sent during the turn at its place, after the message that started it", () => {
    mount([assistant("a1", "Reading."), TOOL, STEER, COMMAND_OK, assistant("a2", "Done.")], "all");
    expect(order()).toEqual([
      "do the thing",
      "Reading.",
      "Read 1 file",
      "NOT src/old, use src/new",
      "Ran 1 command",
      "Done.",
    ]);
  });

  it("keeps the first message when another one arrives before the agent did anything", () => {
    mount([STEER, assistant("a1", "Done.")], "all");
    expect(order()).toEqual(["do the thing", "NOT src/old, use src/new", "Done."]);
  });

  it("shows the input's attachments when the adapter repeats only its text", () => {
    const attachments = [
      {
        id: "att-1",
        kind: "file" as const,
        name: "notes.txt",
        mime: "text/plain",
        bytes: 2048,
        path: "C:/uploads/notes.txt",
      },
    ];
    mount([{ ...STEER, text: "do the thing" }, assistant("a1", "Done.")], "all", {
      ...RUN,
      input: { text: "do the thing", attachments },
    });
    expect(order()).toEqual(["do the thing", "Done."]);
    expect(screen.getByText("notes.txt")).toBeTruthy();
  });

  it.each(["zen", "hide_all", "hide_successful"] as const)(
    "keeps a message sent during the turn in %s mode",
    (mode) => {
      mount([assistant("a1", "Reading."), STEER, assistant("a2", "Done.")], mode);
      expect(screen.getByText("NOT src/old, use src/new")).toBeTruthy();
    },
  );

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

const COMMAND_OK: TurnItem = {
  id: "cmd-1",
  type: "command",
  status: "completed",
  command: "pnpm build",
  exitCode: 0,
  outputPreview: "built",
  outputTruncated: false,
};

const COMMAND_FAILED: TurnItem = {
  id: "cmd-2",
  type: "command",
  status: "completed",
  command: "pnpm test",
  exitCode: 1,
  outputPreview: "1 failed",
  outputTruncated: false,
};

const EDIT: TurnItem = {
  id: "edit-1",
  type: "file_change",
  status: "completed",
  changes: [
    {
      path: "ledger/export.ts",
      kind: "modify",
      diff: [
        "--- a/ledger/export.ts",
        "+++ b/ledger/export.ts",
        "@@ -1,2 +1,3 @@",
        "-old",
        "+new",
        "+newer",
      ].join("\n"),
    },
  ],
};

function receipt(id: string, status: RequestState["status"]): RequestState {
  return {
    threadId: "t1",
    runId: RUN.id,
    request: {
      kind: "approval",
      id,
      subject: "command",
      title: "Run tests",
      detail: "pnpm test",
      options: [{ id: "yes", label: "Allow once", kind: "allow_once" }],
      openedAt: "2026-12-06T10:00:05.000Z",
    },
    status,
    decision: status === "open" ? null : { type: "option", optionId: "yes" },
    resolvedAt: status === "open" ? null : "2026-12-06T10:00:06.000Z",
  };
}

describe("RunBlock work log", () => {
  it("folds tool calls, commands and edits into one line that says what the run did", () => {
    mount([assistant("a1", "Done"), TOOL, COMMAND_OK, EDIT], "all");
    const toggle = screen.getByRole("button", {
      name: "Worked 29 seconds: read 1 file, ran 1 command, edited 1 file",
    });
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(document.querySelectorAll(".tools")).toHaveLength(1);
    expect(document.querySelectorAll(".tools .tool")).toHaveLength(3);
  });

  it("names no time when the run has more than one stretch of work", () => {
    mount([TOOL, assistant("a1", "Halfway"), COMMAND_OK], "all");
    expect(screen.getByRole("button", { name: "Read 1 file" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Ran 1 command" })).toBeTruthy();
  });

  it("closes to its one line and keeps the changed files in view", async () => {
    mount([TOOL, EDIT], "all");
    const toggle = screen.getByRole("button", { name: /^Worked 29 seconds/ });
    await userEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(document.querySelector(".tools")).toBeNull();
    const files = screen.getByRole("group", { name: "Changed files" });
    expect(files.textContent).toContain("ledger/export.ts");
    expect(files.textContent).toContain("+2");
    expect(files.textContent).toContain("\u22121");
    await userEvent.click(toggle);
    expect(document.querySelector(".tools")).not.toBeNull();
  });

  it("opens a failed command by itself and leaves a clean one closed", () => {
    mount([COMMAND_OK, COMMAND_FAILED], "all");
    const [clean, failed] = [...document.querySelectorAll(".cmdcard")];
    expect(clean?.hasAttribute("open")).toBe(false);
    expect(failed?.hasAttribute("open")).toBe(true);
    expect(failed?.textContent).toContain("exit 1");
  });

  it("keeps the receipt of an answered request inside the work log", () => {
    mount(
      [TOOL, { id: "rq1", type: "request", status: "completed", requestId: "req-1" }, COMMAND_OK],
      "all",
      RUN,
      [receipt("req-1", "answered")],
    );
    expect(document.querySelectorAll(".tools")).toHaveLength(1);
    expect(document.querySelector(".tools .resolved")?.textContent).toContain("Allowed");
  });

  it("shows a request that is still open only in the dock, not in the transcript", () => {
    mount(
      [TOOL, { id: "rq1", type: "request", status: "running", requestId: "req-1" }],
      "all",
      RUN,
      [receipt("req-1", "open")],
    );
    expect(document.querySelector(".resolved")).toBeNull();
    expect(screen.queryByText("Run tests")).toBeNull();
  });

  it("lets a receipt that has no work around it stand on its own", () => {
    mount([{ id: "rq1", type: "request", status: "completed", requestId: "req-1" }], "all", RUN, [
      receipt("req-1", "answered"),
    ]);
    expect(document.querySelector(".worklog")).toBeNull();
    expect(document.querySelector(".resolved")).not.toBeNull();
  });

  it("names the agent above its turn and shows the working mark only while it runs", () => {
    mount([assistant("a1", "Hello")], "all");
    expect(document.querySelector(".turn__who")?.textContent).toBe("Agent");
    expect(screen.queryByRole("status", { name: "Agent is working" })).toBeNull();
    cleanup();
    mount([assistant("a1", "Hello")], "all", { ...RUN, status: "running", endedAt: null });
    expect(screen.getByRole("status", { name: "Agent is working" })).toBeTruthy();
  });

  it("says that a waiting message is queued, not that the agent works on it", () => {
    mount([], "all", { ...RUN, status: "queued", startedAt: null, endedAt: null });
    expect(screen.queryByRole("status", { name: "Agent is working" })).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("Queued");
    expect(screen.getByRole("region", { name: "Queued turn" })).toBeTruthy();
  });

  it("says that a message was not sent when the thread was stopped before its turn", () => {
    mount([], "all", { ...RUN, status: "interrupted", startedAt: null });
    expect(screen.getByText("do the thing")).toBeTruthy();
    expect(screen.getByText("Not sent: the thread was stopped first.")).toBeTruthy();
  });

  it("does not call a message unsent when its turn had begun, or when something else ended it", () => {
    mount([], "all", { ...RUN, status: "interrupted" });
    expect(screen.queryByText(/Not sent/)).toBeNull();
    cleanup();
    const failure = { class: "unknown", message: "Uriel restarted", retryable: true } as const;
    mount([], "all", { ...RUN, status: "interrupted", startedAt: null, failure });
    expect(screen.queryByText(/the thread was stopped first/)).toBeNull();
    expect(screen.getByText("Uriel restarted")).toBeTruthy();
  });

  it("names the button on a running command after what it stops: the whole turn", async () => {
    const onStop = vi.fn();
    const command: TurnItem = {
      id: "cmd-live",
      type: "command",
      status: "running",
      command: "pnpm test",
      outputTruncated: false,
    };
    const run: Run = { ...RUN, status: "running", endedAt: null };
    render(
      <RunBlock
        group={group([command], run, [])}
        threadId="t1"
        providers={undefined}
        fallbackProvider={undefined}
        busy
        onRevert={vi.fn()}
        onStop={onStop}
      />,
    );
    expect(screen.queryByRole("button", { name: "Stop command" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Stop the turn" }));
    expect(onStop).toHaveBeenCalledOnce();
  });
});

describe("Stop on a command that outlived its turn", () => {
  const server: TurnItem = {
    id: "dev",
    type: "command",
    status: "running",
    command: "npm run dev",
    outputPreview: "ready",
    outputTruncated: false,
  };

  function mountWhile(busy: boolean, run: Run = RUN) {
    const onStop = vi.fn();
    render(
      <RunBlock
        group={group([server], run, [])}
        threadId="t1"
        providers={undefined}
        fallbackProvider={undefined}
        busy={busy}
        onRevert={vi.fn()}
        onStop={onStop}
      />,
    );
    return onStop;
  }

  it("is offered while no turn runs, named after what it stops then", async () => {
    const onStop = mountWhile(false);
    await userEvent.click(screen.getByRole("button", { name: "Stop background work" }));
    expect(onStop).toHaveBeenCalledOnce();
  });

  it("is not offered while a later turn runs, because it would stop that turn", () => {
    mountWhile(true);
    expect(screen.queryByRole("button", { name: /^Stop/ })).toBeNull();
  });

  it("is offered in the turn that runs", () => {
    mountWhile(true, { ...RUN, status: "running", endedAt: null });
    expect(screen.getByRole("button", { name: "Stop the turn" })).toBeTruthy();
  });

  it("stops the turn while that turn waits for an answer", () => {
    mountWhile(false, { ...RUN, status: "waiting", endedAt: null });
    expect(screen.getByRole("button", { name: "Stop the turn" })).toBeTruthy();
  });
});
