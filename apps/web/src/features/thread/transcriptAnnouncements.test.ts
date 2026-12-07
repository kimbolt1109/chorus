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
