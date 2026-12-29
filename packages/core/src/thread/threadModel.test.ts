import { describe, expect, it } from "vitest";

import { ThreadSchema } from "./threadModel.js";

const AT = "2026-12-06T00:00:00.000Z";

function legacy(): Record<string, unknown> {
  return {
    id: "thread-1",
    projectId: "project-1",
    title: "Legacy thread",
    profileId: "claude",
    model: { model: "opus" },
    mode: "ask",
    status: "idle",
    worktree: null,
    nativeSessionId: null,
    parent: null,
    team: null,
    archived: false,
    pinned: false,
    queuedCount: 0,
    tokens: null,
    lastError: null,
    lastRunId: null,
    createdAt: AT,
    updatedAt: AT,
  };
}

describe("ThreadSchema", () => {
  it("decodes a thread saved before the lifecycle fields and fills every default", () => {
    const decoded = ThreadSchema.parse(legacy());
    expect(decoded.scratch).toBe(false);
    expect(decoded.scratchDir).toBeNull();
    expect(decoded.lifecycle).toBe("active");
    expect(decoded.snoozedUntil).toBeNull();
    expect(decoded.autoSettle).toBe("default");
    expect(decoded.sortOrder).toBe(0);
    expect(decoded.linkedPr).toBeNull();
  });

  it("says how many agents are at work only when the server did", () => {
    expect(ThreadSchema.parse(legacy())).not.toHaveProperty("agentsAtWork");
    expect(ThreadSchema.parse({ ...legacy(), agentsAtWork: 2 }).agentsAtWork).toBe(2);
  });

  it("accepts a scratch thread with no project", () => {
    const decoded = ThreadSchema.parse({
      ...legacy(),
      projectId: null,
      scratch: true,
      scratchDir: "C:/data/scratch/thread-1",
    });
    expect(decoded.projectId).toBeNull();
    expect(decoded.scratch).toBe(true);
    expect(decoded.scratchDir).toBe("C:/data/scratch/thread-1");
  });

  it("keeps a linked pull request and a custom order when they are stored", () => {
    const decoded = ThreadSchema.parse({
      ...legacy(),
      lifecycle: "snoozed",
      snoozedUntil: "2026-12-07T09:00:00.000Z",
      autoSettle: "never",
      sortOrder: 3,
      linkedPr: {
        number: 42,
        url: "https://example.test/pr/42",
        title: "Ship it",
        state: "OPEN",
      },
    });
    expect(decoded.lifecycle).toBe("snoozed");
    expect(decoded.autoSettle).toBe("never");
    expect(decoded.sortOrder).toBe(3);
    expect(decoded.linkedPr?.number).toBe(42);
  });

  it("keeps whether a thread is light, and reads one saved before that existed", () => {
    expect(ThreadSchema.parse({ ...legacy(), light: true }).light).toBe(true);
    expect(ThreadSchema.parse(legacy()).light).toBeUndefined();
  });
});
