import type { Thread } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { orderThreads, reorderIds, sectionThreads } from "./sidebarSections";

function aThread(patch: Partial<Thread> = {}): Thread {
  return {
    id: "thread",
    projectId: "project",
    title: "Thread",
    profileId: "replay",
    model: { model: "replay-fast" },
    mode: "ask",
    status: "idle",
    worktree: null,
    nativeSessionId: null,
    parent: null,
    team: null,
    archived: false,
    pinned: false,
    scratch: false,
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
    createdAt: "2026-12-06T10:00:00.000Z",
    updatedAt: "2026-12-06T10:00:00.000Z",
    ...patch,
  };
}

describe("sidebar sections", () => {
  it("lists every active thread exactly once, across working, pinned, scratch, and projects", () => {
    const threads = [
      aThread({ id: "running", status: "running" }),
      aThread({ id: "waiting", status: "waiting" }),
      aThread({ id: "pinned", pinned: true, status: "running" }),
      aThread({ id: "idle", projectId: "project" }),
      aThread({ id: "scratch", projectId: null, scratch: true, scratchDir: "C:/scratch/x" }),
      aThread({ id: "snoozed", lifecycle: "snoozed" }),
      aThread({ id: "settled", lifecycle: "settled" }),
      aThread({ id: "archived", archived: true }),
    ];

    const sections = sectionThreads(threads);

    expect(sections.working.map((thread) => thread.id)).toEqual(["running", "waiting"]);
    expect(sections.pinned.map((thread) => thread.id)).toEqual(["pinned"]);
    expect(sections.scratch.map((thread) => thread.id)).toEqual(["scratch"]);
    expect(sections.projects.get("project")?.map((thread) => thread.id)).toEqual(["idle"]);
    expect(sections.snoozed.map((thread) => thread.id)).toEqual(["snoozed"]);
    expect(sections.settled.map((thread) => thread.id)).toEqual(["settled"]);

    const listed = [
      ...sections.working,
      ...sections.pinned,
      ...sections.scratch,
      ...(sections.projects.get("project") ?? []),
    ].map((thread) => thread.id);
    expect(new Set(listed).size).toBe(listed.length);
  });

  it("keeps running threads inside projects when workingSection is false and hides pinned/working when boringSidebar is true", () => {
    const threads = [
      aThread({ id: "running", status: "running", projectId: "project" }),
      aThread({ id: "pinned", pinned: true, projectId: "project" }),
      aThread({ id: "idle", projectId: "project" }),
    ];

    const noWorking = sectionThreads(threads, { workingSection: false });
    expect(noWorking.working).toEqual([]);
    expect(noWorking.pinned.map((t) => t.id)).toEqual(["pinned"]);
    expect(noWorking.projects.get("project")?.map((t) => t.id)).toEqual(["idle", "running"]);

    const boring = sectionThreads(threads, { boringSidebar: true });
    expect(boring.working).toEqual([]);
    expect(boring.pinned).toEqual([]);
    expect(boring.projects.get("project")?.map((t) => t.id)).toEqual(["pinned", "idle", "running"]);
  });
});

describe("thread order", () => {
  it("puts pinned threads first, then custom order, then the most recently updated", () => {
    const threads = [
      aThread({ id: "default-old", updatedAt: "2026-12-01T10:00:00.000Z" }),
      aThread({ id: "default-new", updatedAt: "2026-12-05T10:00:00.000Z" }),
      aThread({ id: "custom-second", sortOrder: 2 }),
      aThread({ id: "custom-first", sortOrder: 1 }),
      aThread({ id: "pinned", pinned: true, updatedAt: "2026-11-01T10:00:00.000Z" }),
    ];

    expect(orderThreads(threads).map((thread) => thread.id)).toEqual([
      "pinned",
      "custom-first",
      "custom-second",
      "default-new",
      "default-old",
    ]);
  });
});

describe("reorder", () => {
  it("moves dragged thread before target upward and after target downward (including 1-slot and move-to-end)", () => {
    expect(reorderIds(["a", "b", "c"], "c", "a")).toEqual(["c", "a", "b"]);
    expect(reorderIds(["a", "b", "c"], "c", "b")).toEqual(["a", "c", "b"]);
    expect(reorderIds(["a", "b", "c"], "a", "b")).toEqual(["b", "a", "c"]);
    expect(reorderIds(["a", "b", "c"], "a", "c")).toEqual(["b", "c", "a"]);
  });

  it("leaves the order alone for an unknown id or a drop onto itself", () => {
    expect(reorderIds(["a", "b"], "a", "a")).toEqual(["a", "b"]);
    expect(reorderIds(["a", "b"], "missing", "a")).toEqual(["a", "b"]);
    expect(reorderIds(["a", "b"], "a", "missing")).toEqual(["a", "b"]);
  });
});
