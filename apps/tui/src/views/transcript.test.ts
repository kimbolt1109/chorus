import type { Run, ThreadSnapshot, TurnItem } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { stripAnsi } from "@/ui/ansi.js";
import { createAnsiStyler } from "@/ui/ansi.js";
import { createTheme } from "@/ui/theme.js";
import { renderTranscript, renderTurnItem, type TranscriptOptions } from "./transcript.js";

const theme = createTheme({ noColor: false, ascii: false });

function options(overrides: Partial<TranscriptOptions> = {}): TranscriptOptions {
  return { width: 60, theme, now: 0, frame: 0, ...overrides };
}

function plain(lines: string[]): string[] {
  return lines.map((line) => stripAnsi(line).replace(/\s+$/, ""));
}

const base = { status: "completed" as const };

describe("transcript cards", () => {
  it("renders a user message as a left-bar block with its attachments", () => {
    const item: TurnItem = {
      ...base,
      id: "u1",
      type: "user_message",
      text: "please add a test",
      attachments: [
        {
          id: "a1",
          kind: "file",
          name: "notes.md",
          mime: "text/markdown",
          path: "C:/n.md",
          bytes: 10,
        },
      ],
    };
    expect(plain(renderTurnItem(item, options()))).toEqual([
      "  ▌ please add a test",
      "  ⏎ notes.md",
    ]);
  });

  it("renders assistant text without a card header, and marks streaming with a caret", () => {
    const item: TurnItem = {
      ...base,
      id: "a1",
      type: "assistant_message",
      status: "running",
      text: "working on it",
      streaming: true,
    };
    const rendered = renderTurnItem(item, options({ modelLabel: "opus-5" }));
    expect(stripAnsi(rendered[0] ?? "")).toBe("working on it");
    expect(stripAnsi(rendered.join("\n"))).toContain("▊");
    expect(stripAnsi(rendered.join("\n"))).not.toContain("Agent");
  });

  it("keeps the newest command output lines and counts the rest", () => {
    const output = Array.from({ length: 20 }, (_, index) => `line ${index + 1}`).join("\n");
    const item: TurnItem = {
      ...base,
      id: "c1",
      type: "command",
      command: "pnpm test",
      exitCode: 0,
      outputPreview: output,
      outputTruncated: false,
    };
    const lines = plain(renderTurnItem(item, options({ outputLines: 3 })));
    expect(lines[0]).toMatch(/^\$ pnpm test {2,}exit 0$/);
    expect(lines.some((line) => line.includes("17 earlier lines"))).toBe(true);
    expect(lines[lines.length - 1]).toContain("line 20");
    expect(lines.some((line) => line.includes("line 17"))).toBe(false);
  });

  it("prefers live output while a command runs", () => {
    const item: TurnItem = {
      ...base,
      id: "c1",
      type: "command",
      command: "npm run dev",
      status: "running",
      outputPreview: "old preview",
      outputTruncated: false,
    };
    const lines = plain(renderTurnItem(item, options({ liveOutput: { c1: "listening on 3000" } })));
    expect(lines.join("\n")).toContain("listening on 3000");
    expect(lines.join("\n")).not.toContain("old preview");
  });

  it("colours added and removed diff lines", () => {
    const item: TurnItem = {
      ...base,
      id: "f1",
      type: "file_change",
      changes: [{ path: "src/a.ts", kind: "modify", diff: "@@ -1 +1 @@\n-old\n+new" }],
    };
    const rendered = renderTurnItem(item, options());
    const text = rendered.join("\n");
    expect(text).toContain("\x1b[38;2;79;214;190m+new");
    expect(text).toContain("\x1b[38;2;224;108;117m-old");
  });

  it("renders an error with its class and message", () => {
    const item: TurnItem = {
      ...base,
      id: "e1",
      type: "error",
      status: "failed",
      failure: {
        class: "usage_limit",
        message: "The limit resets soon.",
        retryable: true,
        resetsAt: "2026-12-21T18:00:00.000Z",
      },
    };
    const lines = plain(renderTurnItem(item, options()));
    expect(lines[0]).toContain("usage_limit");
    expect(lines.join("\n")).toContain("The limit resets soon.");
    expect(lines.join("\n")).toContain("resets");
  });

  it("folds reasoning to two lines and says how many are hidden", () => {
    const item: TurnItem = {
      ...base,
      id: "r1",
      type: "reasoning",
      text: ["one", "two", "three", "four"].join("\n"),
      streaming: false,
    };
    const folded = plain(renderTurnItem(item, options({ foldKey: "z" })));
    expect(folded.join("\n")).toContain("2 more · z to open");
    const expanded = plain(renderTurnItem(item, options({ collapsed: new Set<string>() })));
    expect(expanded.join("\n")).toContain("one");
    expect(expanded.join("\n")).not.toContain("more (z to expand)");
  });

  it("draws a thought that is still being written from its live text", () => {
    const item: TurnItem = {
      status: "running",
      id: "r1",
      type: "reasoning",
      text: "saved start",
      streaming: true,
    };
    const liveOutput = { r1: "saved start\nsecond\nthird\nfourth" };

    const drawn = plain(renderTurnItem(item, options({ liveOutput, foldKey: "z" }))).join("\n");

    expect(drawn).toContain("fourth");
    expect(drawn).toContain("2 more · z to open");
    const done = { ...item, status: "completed" as const, streaming: false, text: "final" };
    expect(plain(renderTurnItem(done, options({ liveOutput }))).join("\n")).not.toContain("fourth");
  });

  it("draws a reply that is still being written from its live text", () => {
    const item: TurnItem = {
      status: "running",
      id: "m1",
      type: "assistant_message",
      text: "The plan",
      streaming: true,
    };
    const draw = (shown: TurnItem, live: string): string =>
      plain(renderTurnItem(shown, options({ liveOutput: { m1: live } }))).join("\n");

    expect(draw(item, "The plan has two steps")).toContain("The plan has two steps");
    expect(draw({ ...item, text: "The plan has two steps" }, "The plan")).toContain("two steps");
    const done = { ...item, status: "completed" as const, streaming: false, text: "One step." };
    expect(draw(done, "The plan has two steps")).toContain("One step.");
  });

  it("never exceeds the requested width", () => {
    const item: TurnItem = {
      ...base,
      id: "u1",
      type: "user_message",
      text: "word ".repeat(80),
      attachments: [],
    };
    for (const line of renderTurnItem(item, options({ width: 40 }))) {
      expect(stripAnsi(line).length).toBeLessThanOrEqual(40);
    }
  });
});

describe("renderTranscript", () => {
  const run: Run = {
    id: "r1",
    threadId: "t1",
    ordinal: 1,
    status: "completed",
    input: { text: "hi", attachments: [] },
    model: { model: "claude-opus-5" },
    mode: "ask",
    checkpointRef: null,
    failure: null,
    tokens: { inputTokens: 1200, outputTokens: 300 },
    queuedAt: "2026-12-21T10:00:00.000Z",
    startedAt: "2026-12-21T10:00:01.000Z",
    endedAt: "2026-12-21T10:00:05.000Z",
  };
  const snapshot: ThreadSnapshot = {
    thread: {
      id: "t1",
      projectId: null,
      title: "Test",
      profileId: "p",
      model: { model: "claude-opus-5" },
      mode: "ask",
      status: "idle",
      worktree: null,
      nativeSessionId: null,
      parent: null,
      team: null,
      archived: false,
      pinned: false,
      scratch: true,
      scratchDir: null,
      lifecycle: "active",
      snoozedUntil: null,
      autoSettle: "default",
      sortOrder: 0,
      linkedPr: null,
      queuedCount: 0,
      tokens: null,
      lastError: null,
      lastRunId: null,
      createdAt: "2026-12-21T10:00:00.000Z",
      updatedAt: "2026-12-21T10:00:00.000Z",
    },
    runs: [run],
    items: [
      {
        runId: "r1",
        item: { ...base, id: "u1", type: "user_message", text: "hello", attachments: [] },
      },
    ],
    requests: [],
    hasOlder: true,
  };

  it("draws a turn header with the model, mode, timing and tokens", () => {
    const text = plain(renderTranscript(snapshot, options({ width: 100 }))).join("\n");
    expect(text).toContain("claude-opus-5");
    expect(text).toContain("ask");
    expect(text).toContain("1k in / 300 out");
    expect(text).toContain("4s");
    expect(text).toContain("older turns are loaded");
  });

  it("says why a turn failed, and when its limit resets", () => {
    const resetsAt = "2026-12-21T18:00:00.000Z";
    const failure = {
      class: "usage_limit" as const,
      message: "You've hit your session limit · resets 11pm",
      retryable: true,
      resetsAt,
    };
    const failed = { ...snapshot, runs: [{ ...run, status: "failed" as const, failure }] };
    const rows = plain(renderTranscript(failed, options({ width: 100 })));
    const summary = rows.findIndex((row) => row.includes("✗ failed"));

    expect(rows.slice(summary + 1)).toEqual([
      "  You've hit your session limit · resets 11pm",
      `  resets ${new Date(resetsAt).toLocaleString()}`,
    ]);
  });

  it("does not repeat a reason that an error item of the turn already gives", () => {
    const failure = { class: "provider_error" as const, message: "It crashed.", retryable: false };
    const failed: ThreadSnapshot = {
      ...snapshot,
      runs: [{ ...run, status: "failed", failure }],
      items: [
        { runId: "r1", item: { id: "e1", type: "error", status: "failed", failure } },
        ...snapshot.items,
      ],
    };
    const text = plain(renderTranscript(failed, options({ width: 100 }))).join("\n");
    expect(text.split("It crashed.")).toHaveLength(2);
  });
});

describe("colour off", () => {
  it("emits no escapes when the theme has colour disabled", () => {
    const item: TurnItem = { ...base, id: "n1", type: "notice", level: "info", text: "hello" };
    const rendered = renderTurnItem(item, options({ theme: createTheme({ noColor: true }) }));
    expect(rendered.join("\n")).not.toContain("\x1b[");
  });
});

describe("theme sanity", () => {
  it("uses a real styler", () => {
    expect(createAnsiStyler(true).bold("x")).toBe("x");
  });
});
