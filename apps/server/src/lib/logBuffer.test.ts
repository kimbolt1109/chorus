import { describe, expect, it } from "vitest";

import { LOG_BUFFER_CAPACITY, LogRingBuffer } from "@/lib/logBuffer.js";

const line = (overrides: Record<string, unknown> = {}): string =>
  JSON.stringify({
    t: "2026-12-06T12:00:00.000Z",
    level: "info",
    name: "chorus",
    msg: "listening",
    ...overrides,
  });

describe("LogRingBuffer", () => {
  it("stores a parsed log line and returns the newest first", () => {
    const buffer = new LogRingBuffer();
    buffer.record(line({ msg: "first" }));
    buffer.record(line({ msg: "second" }));

    expect(buffer.size()).toBe(2);
    expect(buffer.recent(100).map((entry) => entry.msg)).toEqual(["second", "first"]);
  });

  it("drops lines that are not LogEntry JSON", () => {
    const buffer = new LogRingBuffer();
    buffer.record("not json");
    buffer.record(JSON.stringify({ level: "info" }));
    buffer.record(line());

    expect(buffer.size()).toBe(1);
  });

  it("keeps at most LOG_BUFFER_CAPACITY entries, dropping the oldest", () => {
    const buffer = new LogRingBuffer();
    for (let index = 0; index < LOG_BUFFER_CAPACITY + 5; index += 1) {
      buffer.record(line({ msg: `entry-${index}` }));
    }

    const recent = buffer.recent(LOG_BUFFER_CAPACITY);
    expect(buffer.size()).toBe(LOG_BUFFER_CAPACITY);
    expect(recent[0]?.msg).toBe(`entry-${LOG_BUFFER_CAPACITY + 4}`);
    expect(recent.at(-1)?.msg).toBe("entry-5");
  });

  it("returns fewer entries than asked for and clears on demand", () => {
    const buffer = new LogRingBuffer();
    expect(buffer.recent(0)).toEqual([]);
    buffer.push({ t: "2026-12-06T12:00:00.000Z", level: "warn", name: "chorus", msg: "one" });

    expect(buffer.recent(10)).toHaveLength(1);
    buffer.clear();
    expect(buffer.recent(10)).toEqual([]);
  });
});
