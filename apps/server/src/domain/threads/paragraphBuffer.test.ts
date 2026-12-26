import type { ItemStatus, TurnItem } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ParagraphBuffer, type StreamingMode } from "./paragraphBuffer.js";

type CommandItem = Extract<TurnItem, { type: "command" }>;

function assistant(
  id: string,
  text: string,
  status: ItemStatus = "running",
  streaming = status === "running",
): TurnItem {
  return { type: "assistant_message", id, status, text, streaming };
}

describe("ParagraphBuffer", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("coalesces chunks in paragraph mode and flushes at double-newline boundaries or 400ms", () => {
    vi.useFakeTimers();
    const flushed: Array<{ runId: string; item: TurnItem }> = [];
    const buffer = new ParagraphBuffer({
      getMode: () => "paragraph",
      onFlush: (runId, item) => flushed.push({ runId, item }),
    });

    buffer.push("run-1", assistant("m1", "Hello"));
    buffer.push("run-1", assistant("m1", "Hello world"));
    expect(flushed).toHaveLength(0);

    // Paragraph boundary triggers immediate flush and cancels the timer.
    buffer.push("run-1", assistant("m1", "Hello world\n\nSecond"));
    expect(flushed).toHaveLength(1);
    expect(flushed[0]?.item).toEqual(assistant("m1", "Hello world\n\nSecond"));

    // Subsequent text without a new paragraph boundary waits up to 400ms.
    buffer.push("run-1", assistant("m1", "Hello world\n\nSecond para"));
    vi.advanceTimersByTime(399);
    expect(flushed).toHaveLength(1);

    vi.advanceTimersByTime(1);
    expect(flushed).toHaveLength(2);
    expect(flushed[1]?.item).toEqual(assistant("m1", "Hello world\n\nSecond para"));

    // Final completed snapshot flushes immediately.
    buffer.push("run-1", assistant("m1", "Hello world\n\nSecond para.", "completed", false));
    expect(flushed).toHaveLength(3);
    expect(flushed[2]?.item.status).toBe("completed");
  });

  it("holds streaming updates in turn mode until terminal status or flushAll", () => {
    vi.useFakeTimers();
    let mode: StreamingMode = "turn";
    const flushed: TurnItem[] = [];
    const buffer = new ParagraphBuffer({
      getMode: () => mode,
      onFlush: (_runId, item) => flushed.push(item),
    });

    buffer.push("run-1", assistant("m1", "Paragraph 1\n\nParagraph 2"));
    vi.advanceTimersByTime(1000);
    expect(flushed).toHaveLength(0);

    buffer.push("run-1", assistant("m1", "Paragraph 1\n\nParagraph 2 done", "completed", false));
    expect(flushed).toHaveLength(1);
    expect(flushed[0]).toEqual(
      assistant("m1", "Paragraph 1\n\nParagraph 2 done", "completed", false),
    );

    // Also flushes buffered content on flushAll (e.g., turn end without completed item).
    buffer.push("run-2", assistant("m2", "Partial answer"));
    expect(flushed).toHaveLength(1);
    buffer.flushAll();
    expect(flushed).toHaveLength(2);
    expect(flushed[1]).toEqual(assistant("m2", "Partial answer"));

    mode = "paragraph";
    expect(mode).toBe("paragraph");
  });

  it("flushes immediately on interrupted and failed statuses and passes non-assistant items through", () => {
    vi.useFakeTimers();
    const flushed: TurnItem[] = [];
    const buffer = new ParagraphBuffer({
      getMode: () => "turn",
      onFlush: (_runId, item) => flushed.push(item),
    });

    const cmd: TurnItem = {
      type: "command",
      id: "c1",
      status: "running",
      command: "pnpm test",
      outputTruncated: false,
    };
    buffer.push("run-1", cmd);
    expect(flushed).toEqual([cmd]);

    buffer.push("run-1", assistant("m1", "Working..."));
    buffer.push("run-1", assistant("m1", "Working...", "interrupted", false));
    buffer.push("run-1", assistant("m2", "Oops", "failed", false));
    expect(flushed).toHaveLength(3);
    expect(flushed[1]?.status).toBe("interrupted");
    expect(flushed[2]?.status).toBe("failed");
  });
});

function reasoning(text: string, status: ItemStatus = "running"): TurnItem {
  return { type: "reasoning", id: "r1", status, text, streaming: status === "running" };
}

function command(outputPreview: string, extra: Partial<CommandItem> = {}): CommandItem {
  return {
    type: "command",
    id: "c1",
    status: "running",
    command: "pnpm test",
    outputPreview,
    outputTruncated: false,
    ...extra,
  };
}

function recording(): { buffer: ParagraphBuffer; flushed: TurnItem[] } {
  const flushed: TurnItem[] = [];
  const buffer = new ParagraphBuffer({
    getMode: () => "paragraph",
    onFlush: (_runId, item) => flushed.push(item),
  });
  return { buffer, flushed };
}

describe("ParagraphBuffer and items that grow while they run", () => {
  it("saves a reasoning block at its start, each time it grows fourfold, and at its end", () => {
    const { buffer, flushed } = recording();
    const final = "x".repeat(100);

    for (let length = 1; length <= 100; length += 1) {
      buffer.push("run-1", reasoning(final.slice(0, length)));
    }
    buffer.push("run-1", reasoning(final, "completed"));

    expect(flushed.map((item) => (item.type === "reasoning" ? item.text.length : -1))).toEqual([
      1, 4, 16, 64, 100,
    ]);
    expect(flushed.at(-1)?.status).toBe("completed");
  });

  it("saves the first text of a block that started empty", () => {
    const { buffer, flushed } = recording();

    buffer.push("run-1", reasoning(""));
    buffer.push("run-1", reasoning("Let me"));
    buffer.push("run-1", reasoning("Let me see"));

    expect(flushed).toEqual([reasoning(""), reasoning("Let me")]);
  });

  it("holds output-only updates of a command, and saves any other change at once", () => {
    const { buffer, flushed } = recording();

    buffer.push("run-1", command("a".repeat(100)));
    buffer.push("run-1", command("a".repeat(150)));
    expect(flushed).toHaveLength(1);

    buffer.push("run-1", command("a".repeat(160), { cwd: "C:/work" }));
    buffer.push("run-1", command("a".repeat(170), { cwd: "C:/work", status: "completed" }));

    expect(flushed).toHaveLength(3);
    expect(flushed[1]).toMatchObject({ cwd: "C:/work", status: "running" });
    expect(flushed[2]).toMatchObject({ status: "completed", outputPreview: "a".repeat(170) });
  });

  it("saves the newest held snapshot when the turn ends, once", () => {
    const { buffer, flushed } = recording();
    buffer.push("run-1", reasoning("abcd"));
    buffer.push("run-1", reasoning("abcde"));

    buffer.flushAll();
    buffer.flushAll();

    expect(flushed).toEqual([reasoning("abcd"), reasoning("abcde")]);
  });

  it("drops held snapshots when cleared", () => {
    const { buffer, flushed } = recording();
    buffer.push("run-1", reasoning("abcd"));
    buffer.push("run-1", reasoning("abcde"));

    buffer.clear();
    buffer.flushAll();

    expect(flushed).toEqual([reasoning("abcd")]);
  });
});
