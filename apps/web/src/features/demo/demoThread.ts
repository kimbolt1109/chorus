import type { RequestState, Run, ThreadItem, ThreadSnapshot } from "@chorus/core";

/**
 * A realistic transcript for demo mode, built on the demo thread `backpressure`.
 * It exercises every item type the thread view can render.
 */
export function demoThreadSnapshot(
  thread: ThreadSnapshot["thread"],
  at: (offset: number) => string,
): ThreadSnapshot {
  const run1: Run = {
    id: "run-1",
    threadId: thread.id,
    ordinal: 1,
    status: "completed",
    input: { text: "Find out why slow clients get disconnected.", attachments: [] },
    model: thread.model,
    mode: thread.mode,
    checkpointRef: `${thread.id}/run-1`,
    failure: null,
    tokens: { inputTokens: 12_480, outputTokens: 1_930 },
    queuedAt: at(-9 * 60_000),
    startedAt: at(-9 * 60_000 + 2_000),
    endedAt: at(-7 * 60_000),
  };
  const run2: Run = {
    id: "run-2",
    threadId: thread.id,
    ordinal: 2,
    status: "running",
    input: {
      text: "Add backpressure to the WebSocket sender, keep the seq guarantee, and add a test. Don't change the protocol schemas.",
      attachments: [],
    },
    model: thread.model,
    mode: thread.mode,
    checkpointRef: `${thread.id}/run-2`,
    failure: null,
    tokens: {
      inputTokens: 31_200,
      outputTokens: 4_110,
      contextTokens: 38_000,
      contextWindow: 200_000,
    },
    queuedAt: at(-2 * 60_000),
    startedAt: at(-2 * 60_000 + 1_000),
    endedAt: null,
  };

  const items: ThreadItem[] = [
    {
      runId: "run-1",
      item: {
        id: "u1",
        type: "user_message",
        status: "completed",
        text: run1.input.text,
        attachments: [],
      },
    },
    {
      runId: "run-1",
      item: {
        id: "a1",
        type: "assistant_message",
        status: "completed",
        streaming: false,
        text: "I'll trace the send path from the subscription loop down to the socket.",
      },
    },
    {
      runId: "run-1",
      item: {
        id: "t1",
        type: "tool_call",
        status: "completed",
        toolName: "Read",
        kind: "read",
        title: "apps/server/src/api/wsSession.ts",
        resultPreview: "export function attachWsSession(socket, deps) {\n  ...\n}",
      },
    },
    {
      runId: "run-1",
      item: {
        id: "a2",
        type: "assistant_message",
        status: "completed",
        streaming: false,
        text: "**Cause.** `pump` calls `socket.send` for every event and never checks `bufferedAmount`. A slow client lets the outgoing buffer grow until the heartbeat gives up.\n\nThe fix:\n\n- Pause above 1 MiB buffered.\n- Resume below 256 KiB.\n- Never drop or reorder events.",
      },
    },
    {
      runId: "run-2",
      item: {
        id: "u2",
        type: "user_message",
        status: "completed",
        text: run2.input.text,
        attachments: [],
      },
    },
    {
      runId: "run-2",
      item: {
        id: "p1",
        type: "todo_list",
        status: "completed",
        entries: [
          { text: "Add HIGH_WATER and LOW_WATER constants", status: "completed" },
          { text: "Pause the send loop while the buffer is full", status: "in_progress" },
          { text: "Close with 1013 after 15 s stuck", status: "pending" },
          { text: "Add a backpressure test", status: "pending" },
        ],
      },
    },
    {
      runId: "run-2",
      item: {
        id: "c1",
        type: "command",
        status: "completed",
        command:
          "pnpm --filter @chorus/server exec vitest run tests/integration/api/wsRpcAndStreams.test.ts",
        cwd: "C:/work/chorus",
        exitCode: 0,
        outputPreview:
          "✓ streams replay in order after reconnect (412ms)\n✓ resumes from the last seq without duplicates (388ms)\nTest Files  1 passed (1)",
        outputTruncated: false,
      },
    },
    {
      runId: "run-2",
      item: {
        id: "f1",
        type: "file_change",
        status: "completed",
        changes: [
          {
            path: "apps/server/src/api/wsSession.ts",
            kind: "modify",
            diff: [
              "--- a/apps/server/src/api/wsSession.ts",
              "+++ b/apps/server/src/api/wsSession.ts",
              "@@ -18,6 +18,9 @@",
              " const REPLAY_MAX_BYTES = 1_048_576;",
              "+const HIGH_WATER = 1_048_576;",
              "+const LOW_WATER = 262_144;",
              "+const DRAIN_TIMEOUT_MS = 15_000;",
              " ",
              " export function attachWsSession(socket, deps) {",
              "@@ -61,7 +64,11 @@",
              "   for (const event of replay) {",
              "-    socket.send(encode(event));",
              "+    if (socket.bufferedAmount > HIGH_WATER) {",
              "+      await waitForDrain(socket, LOW_WATER, DRAIN_TIMEOUT_MS);",
              "+    }",
              "+    socket.send(encode(event));",
              "     cursor = event.seq;",
              "   }",
            ].join("\n"),
          },
        ],
      },
    },
    {
      runId: "run-2",
      item: {
        id: "c2",
        type: "command",
        status: "running",
        command: "pnpm run test",
        cwd: "C:/work/chorus",
        outputPreview: "> chorus@0.1.0 test\n> pnpm -r test\n\npackages/core test$ vitest run",
        outputTruncated: false,
      },
    },
    {
      runId: "run-2",
      item: {
        id: "a3",
        type: "assistant_message",
        status: "completed",
        streaming: false,
        text: "The edit is in. The suite is running now; the backpressure case is the last file.",
      },
    },
  ];

  const requests: RequestState[] = [
    {
      threadId: thread.id,
      runId: "run-2",
      status: "answered",
      resolvedAt: at(-3 * 60_000),
      decision: { type: "option", optionId: "allow" },
      request: {
        kind: "approval",
        id: "req-1",
        subject: "command",
        title: "Run tests",
        detail: "pnpm run test",
        openedAt: at(-3 * 60_000 - 20_000),
        options: [
          { id: "allow", label: "Allow once", kind: "allow_once" },
          { id: "always", label: "Allow for this project", kind: "allow_always" },
          { id: "deny", label: "Deny", kind: "reject_once" },
        ],
      },
    },
    {
      threadId: thread.id,
      runId: "run-2",
      status: "open",
      decision: null,
      resolvedAt: null,
      request: {
        kind: "approval",
        id: "req-2",
        subject: "command",
        title: "Push the branch",
        detail: "git push -u origin chorus/ws-backpressure",
        openedAt: at(-40_000),
        options: [
          { id: "yes", label: "Allow once", kind: "allow_once" },
          { id: "no", label: "Deny", kind: "reject_once" },
        ],
      },
    },
  ];

  return { thread, runs: [run1, run2], items, requests, hasOlder: false };
}
