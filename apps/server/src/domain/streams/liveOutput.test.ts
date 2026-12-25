import { describe, expect, it } from "vitest";

import {
  LiveOutputHub,
  type LiveOutputEndReason,
  type LiveOutputSink,
  outputKey,
  terminalKey,
} from "./liveOutput.js";

interface Recorded {
  writes: Array<{ mode: "replace" | "append"; text: string }>;
  ended: LiveOutputEndReason[];
}

function recordingSink(): LiveOutputSink & Recorded {
  const writes: Recorded["writes"] = [];
  const ended: LiveOutputEndReason[] = [];
  return {
    writes,
    ended,
    write: (mode, text) => writes.push({ mode, text }),
    end: (reason) => ended.push(reason),
  };
}

describe("LiveOutputHub", () => {
  it("builds keys for command output and terminals", () => {
    expect(outputKey("t1", "item-7")).toBe("output:t1:item-7");
    expect(terminalKey("term-2")).toBe("terminal:term-2");
  });

  it("gives a late subscriber the tail as one replace, then live appends", () => {
    const hub = new LiveOutputHub();
    const key = outputKey("t1", "cmd");
    hub.append(key, "line 1\n");
    hub.append(key, "line 2\n");
    const sink = recordingSink();
    hub.subscribe(key, sink);
    hub.append(key, "line 3\n");
    expect(sink.writes).toEqual([
      { mode: "replace", text: "line 1\nline 2\n" },
      { mode: "append", text: "line 3\n" },
    ]);
  });

  it("keeps only the newest characters within the tail limit", () => {
    const hub = new LiveOutputHub(5);
    const key = terminalKey("x");
    hub.append(key, "abcdefgh");
    const sink = recordingSink();
    hub.subscribe(key, sink);
    expect(sink.writes).toEqual([{ mode: "replace", text: "defgh" }]);
  });

  it("replays at most 262,144 characters by default", () => {
    const hub = new LiveOutputHub();
    const key = terminalKey("noisy");
    for (let line = 0; line < 3_000; line += 1) hub.append(key, `${"y".repeat(99)}\n`);
    const sink = recordingSink();
    hub.subscribe(key, sink);
    expect(sink.writes[0]?.text).toHaveLength(262_144);
  });

  it("forwards a replace to subscribers and resets the tail", () => {
    const hub = new LiveOutputHub();
    const key = outputKey("t1", "cmd");
    const sink = recordingSink();
    hub.append(key, "old");
    hub.subscribe(key, sink);
    hub.replace(key, "new");
    const late = recordingSink();
    hub.subscribe(key, late);
    expect(sink.writes.at(-1)).toEqual({ mode: "replace", text: "new" });
    expect(late.writes).toEqual([{ mode: "replace", text: "new" }]);
  });

  it("ends a subscription to a key that is not open with removed", () => {
    const hub = new LiveOutputHub();
    const sink = recordingSink();
    hub.subscribe(outputKey("t1", "missing"), sink);
    expect(sink.writes).toEqual([]);
    expect(sink.ended).toEqual(["removed"]);
  });

  it("ends subscribers with removed when the key closes and forgets its tail", () => {
    const hub = new LiveOutputHub();
    const key = outputKey("t1", "cmd");
    const sink = recordingSink();
    hub.append(key, "done");
    hub.subscribe(key, sink);
    hub.close(key);
    expect(sink.ended).toEqual(["removed"]);
    expect(hub.isOpen(key)).toBe(false);
  });

  it("stops writing to a sink after it unsubscribes", () => {
    const hub = new LiveOutputHub();
    const key = terminalKey("t");
    const sink = recordingSink();
    hub.append(key, "a");
    const unsubscribe = hub.subscribe(key, sink);
    unsubscribe();
    hub.append(key, "b");
    expect(sink.writes).toEqual([{ mode: "replace", text: "a" }]);
  });

  it("ignores empty appends", () => {
    const hub = new LiveOutputHub();
    const key = terminalKey("t");
    hub.append(key, "");
    expect(hub.isOpen(key)).toBe(false);
  });

  it("ends every subscriber with closed on shutdown", () => {
    const hub = new LiveOutputHub();
    const first = recordingSink();
    const second = recordingSink();
    hub.append(outputKey("a", "1"), "x");
    hub.append(terminalKey("b"), "y");
    hub.subscribe(outputKey("a", "1"), first);
    hub.subscribe(terminalKey("b"), second);
    hub.shutdown();
    expect([first.ended, second.ended]).toEqual([["closed"], ["closed"]]);
    expect(hub.isOpen(terminalKey("b"))).toBe(false);
  });
});
