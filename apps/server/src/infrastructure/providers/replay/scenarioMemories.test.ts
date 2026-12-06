import { describe, expect, it } from "vitest";

import { ScenarioMemories } from "./scenarioMemories.js";

describe("ScenarioMemories", () => {
  it("gives a new session an empty memory", () => {
    expect(new ScenarioMemories().open("native-1", undefined)).toEqual({ lastTaskId: null });
  });

  it("hands a resumed session the memory its id already has", () => {
    const memories = new ScenarioMemories();
    const first = memories.open("native-1", undefined);
    first.lastTaskId = "outline";

    const resumed = memories.open("native-1", { nativeSessionId: "native-1", fork: false });

    expect(resumed).toBe(first);
    expect(resumed.lastTaskId).toBe("outline");
  });

  it("starts an id it never issued with an empty memory and keeps it for the next resume", () => {
    const memories = new ScenarioMemories();
    const fresh = memories.open("from-last-run", { nativeSessionId: "from-last-run", fork: false });
    expect(fresh).toEqual({ lastTaskId: null });

    fresh.lastTaskId = "verify";
    const again = memories.open("from-last-run", { nativeSessionId: "from-last-run", fork: false });
    expect(again.lastTaskId).toBe("verify");
  });

  it("copies the source memory into a fork and lets the two diverge", () => {
    const memories = new ScenarioMemories();
    const source = memories.open("native-1", undefined);
    source.lastTaskId = "outline";

    const fork = memories.open("native-2", { nativeSessionId: "native-1", fork: true });
    expect(fork).toEqual({ lastTaskId: "outline" });
    expect(fork).not.toBe(source);

    fork.lastTaskId = "verify";
    expect(source.lastTaskId).toBe("outline");
    source.lastTaskId = "docs";
    expect(memories.open("native-2", { nativeSessionId: "native-2", fork: false }).lastTaskId).toBe(
      "verify",
    );
  });

  it("starts a fork of an id it never issued with an empty memory", () => {
    const fork = new ScenarioMemories().open("native-2", {
      nativeSessionId: "from-last-run",
      fork: true,
    });
    expect(fork).toEqual({ lastTaskId: null });
  });
});
