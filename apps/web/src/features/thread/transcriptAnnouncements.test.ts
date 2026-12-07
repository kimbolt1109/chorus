import type { RequestState, Run, ThreadItem } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { collectAnnouncements } from "./transcriptAnnouncements";

function run(status: Run["status"], ordinal = 1): Run {
  return {
    id: "run-" + ordinal,
    threadId: "t1",
    ordinal,
    status,
    input: { text: "go", attachments: [] },
    model: { model: "opus-5.5" },
    mode: "ask",
    checkpointRef: null,
    failure: null,
    tokens: null,
    queuedAt: "2026-12-06T10:00:00.000Z",
    startedAt: null,
    endedAt: null,
  };
}

function item(entry: ThreadItem["item"]): ThreadItem {
  return { runId: "run-1", item: entry };
}

function approval(): RequestState {
  return {
    threadId: "t1",
    runId: "run-1",
    request: {
      id: "req-1",
      kind: "approval",
      subject: "command",
      title: "Run pnpm test",
      detail: "pnpm run test",
      options: [{ id: "allow", label: "Allow", kind: "allow_once" }],
      openedAt: "2026-12-06T10:00:00.000Z",
    },
    status: "open",
    decision: null,
    resolvedAt: null,
  };
}

const REASONING = item({
  id: "think-1",
  type: "reasoning",
  status: "completed",
  text: "private chain of thought",
  streaming: false,
});

const MESSAGE = item({
  id: "msg-1",
  type: "assistant_message",
  status: "completed",
  text: "I changed three files.",
  streaming: false,
});

const TOOL = item({
  id: "tool-1",
  type: "tool_call",
  status: "completed",
  toolName: "Read",
  kind: "read",
  title: "readme.ts",
});

describe("collectAnnouncements", () => {
  it("announces run status and an open approval in status mode", () => {
    const batch = collectAnnouncements(
      {
        runs: [run("running"), run("failed", 2)],
        items: [REASONING, MESSAGE, TOOL],
        requests: [approval()],
      },
      "status",
      new Set(),
    );
    expect(batch.messages).toEqual([
      "Turn 1 started.",
      "Turn 2 failed.",
      "Approval needed: Run pnpm test",
    ]);
  });

  it("adds completed assistant messages in status_and_messages", () => {
    const batch = collectAnnouncements(
      { runs: [], items: [MESSAGE], requests: [] },
      "status_and_messages",
      new Set(),
    );
    expect(batch.messages).toEqual(["Agent: I changed three files."]);
  });

  it("adds tool completions in everything", () => {
    const batch = collectAnnouncements(
      { runs: [], items: [TOOL], requests: [] },
      "everything",
      new Set(),
    );
    expect(batch.messages).toEqual(["Tool Read finished: readme.ts"]);
  });

  it("announces completed commands and file changes in everything, and only there", () => {
    const command = item({
      id: "cmd-1",
      type: "command",
      status: "completed",
      command: "pnpm test\n--reporter=dot",
      outputTruncated: false,
    });
    const oneFile = item({
      id: "edit-1",
      type: "file_change",
      status: "completed",
      changes: [{ path: "src/a.ts", kind: "modify" }],
    });
    const input = { runs: [], items: [command, oneFile], requests: [] };
    expect(collectAnnouncements(input, "everything", new Set()).messages).toEqual([
      "Command finished: pnpm test",
      "File changed: src/a.ts",
    ]);
    expect(collectAnnouncements(input, "status_and_messages", new Set()).messages).toEqual([]);
    expect(collectAnnouncements(input, "status", new Set()).messages).toEqual([]);
  });

  it("lists up to three changed paths and counts the rest", () => {
    const edit = (paths: string[]) =>
      item({
        id: "edit-" + paths.length,
        type: "file_change",
        status: "completed",
        changes: paths.map((path) => ({ path, kind: "modify" as const })),
      });
    const batch = collectAnnouncements(
      {
        runs: [],
        items: [edit(["a", "b"]), edit(["a", "b", "c", "d", "e"]), edit([])],
        requests: [],
      },
      "everything",
      new Set(),
    );
    expect(batch.messages).toEqual(["Files changed: a, b", "Files changed: a, b, c and 2 more"]);
  });

  it("waits for a command or file change to complete before announcing it", () => {
    const running = [
      item({
        id: "cmd-2",
        type: "command",
        status: "running",
        command: "pnpm build",
        outputTruncated: false,
      }),
      item({
        id: "edit-2",
        type: "file_change",
        status: "running",
        changes: [{ path: "src/b.ts", kind: "add" }],
      }),
    ];
    const first = collectAnnouncements(
      { runs: [], items: running, requests: [] },
      "everything",
      new Set(),
    );
    expect(first.messages).toEqual([]);
    const done = running.map((entry) => ({
      ...entry,
      item: { ...entry.item, status: "completed" as const },
    }));
    const second = collectAnnouncements(
      { runs: [], items: done, requests: [] },
      "everything",
      first.seen,
    );
    expect(second.messages).toEqual(["Command finished: pnpm build", "File changed: src/b.ts"]);
  });

  it("never announces a completed reasoning item, even in everything", () => {
    const batch = collectAnnouncements(
      { runs: [], items: [REASONING], requests: [] },
      "everything",
      new Set(),
    );
    expect(batch.messages).toEqual([]);
    expect(batch.seen.size).toBe(0);
  });

  it("marks items announceable only in a richer mode as seen once that mode runs, so a switch can prime silently", () => {
    const command = item({
      id: "cmd-3",
      type: "command",
      status: "completed",
      command: "pnpm lint",
      outputTruncated: false,
    });
    const input = { runs: [], items: [MESSAGE, TOOL, command], requests: [] };
    const quiet = collectAnnouncements(input, "status", new Set());
    expect(quiet.messages).toEqual([]);
    const richer = collectAnnouncements(input, "everything", quiet.seen);
    expect(richer.messages.length).toBeGreaterThan(0);
    const settled = collectAnnouncements(input, "everything", richer.seen);
    expect(settled.messages).toEqual([]);
  });

  it("never announces reasoning in any mode", () => {
    for (const mode of ["status", "status_and_messages", "everything"] as const) {
      const batch = collectAnnouncements(
        { runs: [run("running")], items: [REASONING], requests: [] },
        mode,
        new Set(),
      );
      expect(batch.messages.join(" ")).not.toContain("private chain of thought");
    }
  });

  it("does not repeat what was already announced", () => {
    const first = collectAnnouncements(
      { runs: [run("completed")], items: [MESSAGE], requests: [approval()] },
      "status_and_messages",
      new Set(),
    );
    const second = collectAnnouncements(
      { runs: [run("completed")], items: [MESSAGE], requests: [approval()] },
      "status_and_messages",
      first.seen,
    );
    expect(first.messages).toHaveLength(3);
    expect(second.messages).toEqual([]);
  });

  it("skips a streaming assistant message until it completes", () => {
    const batch = collectAnnouncements(
      {
        runs: [],
        items: [
          item({
            id: "msg-2",
            type: "assistant_message",
            status: "running",
            text: "Partial",
            streaming: true,
          }),
        ],
        requests: [],
      },
      "status_and_messages",
      new Set(),
    );
    expect(batch.messages).toEqual([]);
  });
});
