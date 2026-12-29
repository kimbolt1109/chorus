import type { ItemStatus, TurnItem } from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { itemStreams, LiveOutputHub, outputKey } from "@/domain/streams/liveOutput.js";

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

type Live = { itemId: string; mode: "replace" | "append" | "end"; text: string };

/** A buffer that notes what it saves and what it sends to the live streams. */
function recording(
  getMode: () => StreamingMode = () => "paragraph",
  onSave?: (item: TurnItem) => void,
) {
  const flushed: TurnItem[] = [];
  const live: Live[] = [];
  const hub = new LiveOutputHub();
  const { show, end } = itemStreams(hub, "t1");
  const buffer = new ParagraphBuffer({
    getMode,
    onFlush: (_runId, item) => {
      flushed.push(item);
      onSave?.(item);
    },
    live: {
      show: (itemId, shown, text) => {
        const isMore = shown !== undefined && text.startsWith(shown);
        live.push({
          itemId,
          mode: isMore ? "append" : "replace",
          text: isMore ? text.slice(shown.length) : text,
        });
        show(itemId, shown, text);
      },
      end: (itemId) => {
        live.push({ itemId, mode: "end", text: "" });
        end(itemId);
      },
    },
  });
  /** What a reader who joins now gets, or null when there is nothing to follow. */
  const seenBy = (itemId: string): string | null => {
    let seen: string | null = null;
    hub.subscribe(outputKey("t1", itemId), {
      write: (_mode, text) => (seen = text),
      end: () => {},
    });
    return seen;
  };
  return { buffer, flushed, live, seenBy };
}

const savedTexts = (items: readonly TurnItem[]) =>
  items.map((item) => (item.type === "assistant_message" ? item.text : item.type));

describe("ParagraphBuffer and messages", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("reports a message that could not be saved on the timer, and saves it the next time", () => {
    const saved: TurnItem[] = [];
    const reported: unknown[] = [];
    let fault: Error | null = new Error("no");
    const buffer = new ParagraphBuffer({
      getMode: () => "paragraph",
      onFlush: (_runId, item) => {
        if (fault !== null) throw fault;
        saved.push(item);
      },
      live: itemStreams(new LiveOutputHub(), "t1"),
      onFailedSave: (error) => reported.push(error),
    });

    buffer.push("run-1", assistant("m1", "Hello"));
    vi.advanceTimersByTime(400);
    expect(reported).toEqual([fault]);
    fault = null;
    buffer.flushAll();

    expect(saved).toEqual([assistant("m1", "Hello")]);
  });

  it("shows a message at paragraph breaks and every 400 ms, and saves only some of it", () => {
    const { buffer, flushed, live } = recording();

    buffer.push("run-1", assistant("m1", "Hello"));
    buffer.push("run-1", assistant("m1", "Hello world"));
    vi.advanceTimersByTime(300);
    expect(live).toEqual([]);

    buffer.push("run-1", assistant("m1", "Hello world\n\nSecond"));
    expect(live).toEqual([{ itemId: "m1", mode: "replace", text: "Hello world\n\nSecond" }]);
    expect(flushed).toEqual([assistant("m1", "Hello world\n\nSecond")]);

    buffer.push("run-1", assistant("m1", "Hello world\n\nSecond para"));
    vi.advanceTimersByTime(399);
    expect(live).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(live[1]).toEqual({ itemId: "m1", mode: "append", text: " para" });
    expect(flushed).toHaveLength(1);

    const final = assistant("m1", "Hello world\n\nSecond para.", "completed", false);
    buffer.push("run-1", final);
    expect(live[2]).toEqual({ itemId: "m1", mode: "end", text: "" });
    expect(flushed).toEqual([assistant("m1", "Hello world\n\nSecond"), final]);
  });

  it("saves a message at its start, each time it has grown fourfold, and at its end", () => {
    const { buffer, flushed, seenBy } = recording();
    const final = "x".repeat(100);

    for (let length = 1; length <= 100; length += 1) {
      buffer.push("run-1", assistant("m1", final.slice(0, length)));
      vi.advanceTimersByTime(400);
      expect(seenBy("m1")).toBe(final.slice(0, length));
    }
    buffer.push("run-1", assistant("m1", final, "completed"));

    expect(savedTexts(flushed).map((text) => text.length)).toEqual([1, 4, 16, 64, 100]);
    expect(flushed.at(-1)?.status).toBe("completed");
    expect(seenBy("m1")).toBeNull();
  });

  it("saves a message that goes on growing every 30 seconds", () => {
    const { buffer, flushed } = recording();
    const start = "x".repeat(1_000);
    for (let second = 0; second <= 60; second += 1) {
      buffer.push("run-1", assistant("m1", start + "y".repeat(second)));
      vi.advanceTimersByTime(1_000);
    }
    expect(savedTexts(flushed).map((text) => text.length)).toEqual([1_000, 1_030, 1_060]);
  });

  it("has the stream open and up to date by the time a reader hears of the message", () => {
    const seen: (string | null)[] = [];
    const { buffer, seenBy } = recording(undefined, (item) => seen.push(seenBy(item.id)));
    buffer.push("run-1", assistant("m1", "One.\n\n"));
    buffer.push("run-1", assistant("m1", "One.\n\nTwo"));
    buffer.flushAll();
    expect(seen).toEqual(["One.\n\n", "One.\n\nTwo"]);
  });

  it("saves a message at once when its text was rewritten", () => {
    const { buffer, flushed, live } = recording();
    for (const text of ["A first try", "Another"]) {
      buffer.push("run-1", assistant("m1", text));
      vi.advanceTimersByTime(400);
    }
    expect(savedTexts(flushed)).toEqual(["A first try", "Another"]);
    expect(live.at(-1)).toEqual({ itemId: "m1", mode: "replace", text: "Another" });
  });

  it("sees a paragraph break whose characters arrive one by one", () => {
    const { buffer, live } = recording();
    const text = "One\r\n\r\nTwo\n\nThree\n\n\n\n";
    for (let length = 1; length <= text.length; length += 1) {
      buffer.push("run-1", assistant("m1", text.slice(0, length)));
    }
    expect(live.map((entry) => entry.text)).toEqual([
      "One\r\n\r\n",
      "Two\n\n",
      "Three\n\n",
      "\n\n",
    ]);
  });

  it("looks for a paragraph break only in the text that is new", () => {
    const { buffer, live } = recording();
    const exec = RegExp.prototype.exec;
    let searched = 0;
    const spy = vi.spyOn(RegExp.prototype, "exec").mockImplementation(function (
      this: RegExp,
      text: string,
    ) {
      const from = this.lastIndex;
      const found = exec.call(this, text);
      searched += (found === null ? text.length : this.lastIndex) - from;
      return found;
    });
    const pushes = 200;
    let text = "One.\n\n";
    try {
      for (let push = 1; push <= pushes; push += 1) {
        text += "A long paragraph. ";
        buffer.push("run-1", assistant("m1", text));
      }
    } finally {
      spy.mockRestore();
    }

    expect(live).toHaveLength(1);
    expect(searched).toBeGreaterThanOrEqual(text.length);
    // A break can begin in the last few characters of the text before.
    expect(searched).toBeLessThan(text.length + pushes * 4);
  });

  it("shows nothing of a message in turn mode before it ends or the turn does", () => {
    const { buffer, flushed, live } = recording(() => "turn");

    buffer.push("run-1", assistant("m1", "Paragraph 1\n\nParagraph 2"));
    vi.advanceTimersByTime(1_000);
    expect(flushed).toEqual([]);
    expect(live).toEqual([]);

    const final = assistant("m1", "Paragraph 1\n\nParagraph 2 done", "completed", false);
    buffer.push("run-1", final);
    expect(flushed).toEqual([final]);

    buffer.push("run-2", assistant("m2", "Partial answer"));
    expect(flushed).toHaveLength(1);
    buffer.flushAll();
    expect(flushed.slice(1)).toEqual([assistant("m2", "Partial answer")]);
  });

  it("goes quiet when the preference changes to turn while a message is written", () => {
    let mode: StreamingMode = "paragraph";
    const { buffer, flushed, seenBy } = recording(() => mode);
    buffer.push("run-1", assistant("m1", "One\n\n"));
    mode = "turn";
    buffer.push("run-1", assistant("m1", "One\n\nTwo\n\nThree\n\nFour\n\nFive\n\n"));
    vi.advanceTimersByTime(1_000);
    expect(seenBy("m1")).toBe("One\n\n");
    expect(flushed).toHaveLength(1);
  });

  it("saves what is held in the middle of a turn, and the message streams on", () => {
    const { buffer, flushed, live, seenBy } = recording();
    buffer.push("run-1", assistant("m1", "One.\n\n"));
    buffer.push("run-1", assistant("m1", "One.\n\nTwo"));

    buffer.flushAll();
    buffer.flushAll();
    expect(savedTexts(flushed)).toEqual(["One.\n\n", "One.\n\nTwo"]);
    buffer.push("run-1", assistant("m1", "One.\n\nTwo.\n\n"));

    expect(seenBy("m1")).toBe("One.\n\nTwo.\n\n");
    expect(live.map((entry) => entry.mode)).toEqual(["replace", "append", "append"]);
    expect(flushed).toHaveLength(2);
  });

  it("saves what readers see of a run, once, when another thread is about to read it", () => {
    let mode: StreamingMode = "paragraph";
    const { buffer, flushed, live } = recording(() => mode);
    for (const [runId, id] of [
      ["run-1", "seen"],
      ["run-2", "other"],
    ] as const) {
      buffer.push(runId, assistant(id, "One.\n\n"));
      buffer.push(runId, assistant(id, "One.\n\nTwo.\n\n"));
      buffer.push(runId, assistant(id, "One.\n\nTwo.\n\nHalf a sen"));
    }
    const shown = [...live];
    mode = "turn";
    buffer.push("run-1", assistant("unseen", "Not yet"));

    buffer.saveShown("run-1");
    buffer.saveShown("run-1");

    expect(flushed.slice(2)).toEqual([assistant("seen", "One.\n\nTwo.\n\n")]);
    expect(live).toEqual(shown);
  });

  it("goes on showing and saving a message after what was seen of it was saved", () => {
    const { buffer, flushed, seenBy } = recording();
    buffer.push("run-1", assistant("m1", "One.\n\n"));
    buffer.push("run-1", assistant("m1", "One.\n\nTwo"));
    buffer.saveShown("run-1");

    vi.advanceTimersByTime(400);
    expect(seenBy("m1")).toBe("One.\n\nTwo");
    buffer.flushAll();

    expect(savedTexts(flushed)).toEqual(["One.\n\n", "One.\n\nTwo"]);
  });

  it("closes the messages of a finished run and no others", () => {
    const { buffer, flushed, seenBy } = recording();
    buffer.push("run-1", assistant("m1", "One.\n\n"));
    buffer.push("run-1", assistant("m1", "One.\n\nTwo"));
    buffer.push("run-2", assistant("m2", "Other.\n\n"));

    buffer.finishRun("run-1");

    expect(savedTexts(flushed)).toEqual(["One.\n\n", "Other.\n\n", "One.\n\nTwo"]);
    expect(seenBy("m1")).toBeNull();
    expect(seenBy("m2")).toBe("Other.\n\n");
  });

  it("lets the agents of a finished run go on writing when they work in the background", () => {
    const { buffer, seenBy } = recording();
    const nested = (text: string): TurnItem => ({
      ...assistant("a1", text),
      parentItemId: "agent",
    });
    buffer.push("run-1", nested("One.\n\n"));

    buffer.finishRun("run-1", { agentsGoOn: true });
    buffer.push("run-1", nested("One.\n\nTwo.\n\n"));
    expect(seenBy("a1")).toBe("One.\n\nTwo.\n\n");

    buffer.finishRun("run-1");
    expect(seenBy("a1")).toBeNull();
  });

  it("closes every message and saves nothing more once cleared", () => {
    const { buffer, flushed, seenBy } = recording();
    buffer.push("run-1", assistant("m1", "One.\n\n"));
    buffer.push("run-1", assistant("m1", "One.\n\nTwo"));

    buffer.clear();
    vi.advanceTimersByTime(1_000);

    expect(savedTexts(flushed)).toEqual(["One.\n\n"]);
    expect(seenBy("m1")).toBeNull();
  });

  it("flushes immediately on interrupted and failed statuses and passes other items through", () => {
    const { buffer, flushed } = recording(() => "turn");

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
