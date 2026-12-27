import { describe, expect, it } from "vitest";

import { applyShellEvent, applyTeamEvent } from "./applyEvents.js";
import {
  emptyShell,
  emptyTeam,
  project,
  provider,
  teamMessage,
  teamRun,
  teamTask,
  thread,
} from "./applyEvents.fixtures.js";
import type { TeamSnapshot } from "./streams.js";

describe("applyShellEvent", () => {
  it("sorts projects by name ignoring case, then by id", () => {
    let state = emptyShell();
    state = applyShellEvent(state, { type: "project.upserted", project: project("b", "beta") });
    state = applyShellEvent(state, { type: "project.upserted", project: project("z", "Alpha") });
    state = applyShellEvent(state, { type: "project.upserted", project: project("a", "alpha") });
    expect(state.projects.map((entry) => entry.id)).toEqual(["a", "z", "b"]);
  });

  it("replaces a project with the same id instead of adding a second one", () => {
    const first = applyShellEvent(emptyShell(), {
      type: "project.upserted",
      project: project("a", "Old"),
    });
    const next = applyShellEvent(first, {
      type: "project.upserted",
      project: project("a", "New"),
    });
    expect(next.projects).toHaveLength(1);
    expect(next.projects[0]?.name).toBe("New");
  });

  it("removes a project and returns the same state when the project is unknown", () => {
    const state = applyShellEvent(emptyShell(), {
      type: "project.upserted",
      project: project("a", "A"),
    });
    expect(applyShellEvent(state, { type: "project.removed", projectId: "a" }).projects).toEqual(
      [],
    );
    expect(applyShellEvent(state, { type: "project.removed", projectId: "nope" })).toBe(state);
  });

  it("orders threads pinned first, then newest update first, then by id", () => {
    let state = emptyShell();
    const events = [
      thread("old", { updatedAt: "2026-12-01T00:00:00.000Z" }),
      thread("new", { updatedAt: "2026-12-03T00:00:00.000Z" }),
      thread("pinned", { pinned: true, updatedAt: "2026-11-01T00:00:00.000Z" }),
      thread("a-tie", { updatedAt: "2026-12-03T00:00:00.000Z" }),
    ];
    for (const entry of events) {
      state = applyShellEvent(state, { type: "thread.upserted", thread: entry });
    }
    expect(state.threads.map((entry) => entry.id)).toEqual(["pinned", "a-tie", "new", "old"]);
  });

  it("orders explicit sortOrder values ascending, after pinned threads and before the default", () => {
    let state = emptyShell();
    const events = [
      thread("default-new", { updatedAt: "2026-12-05T00:00:00.000Z" }),
      thread("ordered-2", { sortOrder: 2, updatedAt: "2026-12-01T00:00:00.000Z" }),
      thread("ordered-1", { sortOrder: 1, updatedAt: "2026-12-02T00:00:00.000Z" }),
      thread("pinned", { pinned: true, updatedAt: "2026-11-01T00:00:00.000Z" }),
    ];
    for (const entry of events) {
      state = applyShellEvent(state, { type: "thread.upserted", thread: entry });
    }
    expect(state.threads.map((entry) => entry.id)).toEqual([
      "pinned",
      "ordered-1",
      "ordered-2",
      "default-new",
    ]);
  });

  it("falls back to newest update for threads whose sortOrder is 0", () => {
    let state = emptyShell();
    state = applyShellEvent(state, {
      type: "thread.upserted",
      thread: thread("older", { sortOrder: 0, updatedAt: "2026-12-01T00:00:00.000Z" }),
    });
    state = applyShellEvent(state, {
      type: "thread.upserted",
      thread: thread("newer", { sortOrder: 0, updatedAt: "2026-12-02T00:00:00.000Z" }),
    });
    expect(state.threads.map((entry) => entry.id)).toEqual(["newer", "older"]);
  });

  it("removes a thread from the shell when it is upserted as archived", () => {
    const state = applyShellEvent(emptyShell(), {
      type: "thread.upserted",
      thread: thread("t1"),
    });
    const next = applyShellEvent(state, {
      type: "thread.upserted",
      thread: thread("t1", { archived: true }),
    });
    expect(next.threads).toEqual([]);
  });

  it("returns the same state when an archived thread is not in the shell", () => {
    const state = emptyShell();
    expect(
      applyShellEvent(state, { type: "thread.upserted", thread: thread("x", { archived: true }) }),
    ).toBe(state);
  });

  it("removes a thread on thread.removed and ignores unknown thread ids", () => {
    const state = applyShellEvent(emptyShell(), { type: "thread.upserted", thread: thread("t1") });
    expect(applyShellEvent(state, { type: "thread.removed", threadId: "t1" }).threads).toEqual([]);
    expect(applyShellEvent(state, { type: "thread.removed", threadId: "t2" })).toBe(state);
  });

  it("orders team runs newest first and removes them by id", () => {
    let state = emptyShell();
    state = applyShellEvent(state, {
      type: "team.upserted",
      run: teamRun("early", "2026-12-01T00:00:00.000Z"),
    });
    state = applyShellEvent(state, {
      type: "team.upserted",
      run: teamRun("late", "2026-12-02T00:00:00.000Z"),
    });
    expect(state.teamRuns.map((entry) => entry.id)).toEqual(["late", "early"]);
    const removed = applyShellEvent(state, { type: "team.removed", runId: "late" });
    expect(removed.teamRuns.map((entry) => entry.id)).toEqual(["early"]);
    expect(applyShellEvent(state, { type: "team.removed", runId: "nope" })).toBe(state);
  });

  it("keys providers by profile id and sorts them by label", () => {
    let state = emptyShell();
    state = applyShellEvent(state, { type: "provider.upserted", entry: provider("c", "Codex") });
    state = applyShellEvent(state, { type: "provider.upserted", entry: provider("a", "Agy") });
    state = applyShellEvent(state, {
      type: "provider.upserted",
      entry: provider("c", "Codex", false),
    });
    expect(state.providers.map((entry) => entry.profile.id)).toEqual(["a", "c"]);
    expect(state.providers[1]?.profile.enabled).toBe(false);
  });

  it("removes a provider by profile id and ignores unknown ones", () => {
    const state = applyShellEvent(emptyShell(), {
      type: "provider.upserted",
      entry: provider("a", "Agy"),
    });
    expect(applyShellEvent(state, { type: "provider.removed", profileId: "a" }).providers).toEqual(
      [],
    );
    expect(applyShellEvent(state, { type: "provider.removed", profileId: "zzz" })).toBe(state);
  });

  it("does not mutate the input state or its arrays", () => {
    const state = applyShellEvent(emptyShell(), {
      type: "project.upserted",
      project: project("b", "B"),
    });
    const frozen = structuredClone(state);
    applyShellEvent(state, { type: "project.upserted", project: project("a", "A") });
    expect(state).toEqual(frozen);
  });

  it("gives a deep-equal result when the same event is applied twice", () => {
    const events = [
      { type: "project.upserted", project: project("a", "A") },
      { type: "thread.upserted", thread: thread("t1", { pinned: true }) },
      { type: "team.upserted", run: teamRun("run1") },
      { type: "provider.upserted", entry: provider("a", "Agy") },
    ] as const;
    for (const event of events) {
      const once = applyShellEvent(emptyShell(), event);
      expect(applyShellEvent(once, event)).toEqual(once);
    }
  });
});

describe("applyTeamEvent", () => {
  it("replaces the run when ids match and ignores a different run", () => {
    const state = emptyTeam();
    const updated = { ...teamRun("run1"), status: "completed" as const };
    expect(applyTeamEvent(state, { type: "team.upserted", run: updated }).run.status).toBe(
      "completed",
    );
    expect(applyTeamEvent(state, { type: "team.upserted", run: teamRun("other") })).toBe(state);
  });

  it("orders tasks by their position in the plan", () => {
    let state = emptyTeam(["first", "second", "third"]);
    state = applyTeamEvent(state, { type: "task.upserted", task: teamTask("third") });
    state = applyTeamEvent(state, { type: "task.upserted", task: teamTask("first") });
    state = applyTeamEvent(state, { type: "task.upserted", task: teamTask("second") });
    expect(state.tasks.map((entry) => entry.id)).toEqual(["first", "second", "third"]);
  });

  it("places tasks missing from the plan after planned ones, ordered by id", () => {
    let state = emptyTeam(["planned"]);
    state = applyTeamEvent(state, { type: "task.upserted", task: teamTask("zeta") });
    state = applyTeamEvent(state, { type: "task.upserted", task: teamTask("alpha") });
    state = applyTeamEvent(state, { type: "task.upserted", task: teamTask("planned") });
    expect(state.tasks.map((entry) => entry.id)).toEqual(["planned", "alpha", "zeta"]);
  });

  it("replaces a task with the same id instead of adding a second one", () => {
    let state = emptyTeam(["a"]);
    state = applyTeamEvent(state, { type: "task.upserted", task: teamTask("a") });
    state = applyTeamEvent(state, {
      type: "task.upserted",
      task: teamTask("a", { status: "running" }),
    });
    expect(state.tasks).toHaveLength(1);
    expect(state.tasks[0]?.status).toBe("running");
  });

  it("reorders existing tasks when the run is replaced with a new plan", () => {
    let state = emptyTeam(["a", "b"]);
    state = applyTeamEvent(state, { type: "task.upserted", task: teamTask("a") });
    state = applyTeamEvent(state, { type: "task.upserted", task: teamTask("b") });
    const next = applyTeamEvent(state, {
      type: "team.upserted",
      run: teamRun("run1", undefined, ["b", "a"]),
    });
    expect(next.tasks.map((entry) => entry.id)).toEqual(["b", "a"]);
  });

  it("ignores a task that belongs to another run", () => {
    const state = emptyTeam();
    expect(applyTeamEvent(state, { type: "task.upserted", task: teamTask("a", {}, "other") })).toBe(
      state,
    );
  });

  it("keeps messages sorted by time then id and skips a message id it already holds", () => {
    let state = emptyTeam();
    state = applyTeamEvent(state, {
      type: "message.added",
      message: teamMessage("m2", "2026-12-01T00:00:02.000Z"),
    });
    state = applyTeamEvent(state, {
      type: "message.added",
      message: teamMessage("m1", "2026-12-01T00:00:01.000Z"),
    });
    state = applyTeamEvent(state, {
      type: "message.added",
      message: teamMessage("a0", "2026-12-01T00:00:02.000Z"),
    });
    expect(state.messages.map((entry) => entry.id)).toEqual(["m1", "a0", "m2"]);
    const again = applyTeamEvent(state, {
      type: "message.added",
      message: { ...teamMessage("m1", "2026-12-01T00:00:09.000Z"), text: "changed" },
    });
    expect(again).toBe(state);
  });

  it("takes over who has been given a message it already holds, and nothing else", () => {
    const waiting = { ...teamMessage("m1", "2026-12-01T00:00:01.000Z"), deliveredTo: [] };
    let state = applyTeamEvent(emptyTeam(), { type: "message.added", message: waiting });
    state = applyTeamEvent(state, {
      type: "message.added",
      message: { ...waiting, text: "changed", deliveredTo: ["th-1"] },
    });
    expect(state.messages).toEqual([{ ...waiting, deliveredTo: ["th-1"] }]);
  });

  it("ignores a message that belongs to another run", () => {
    const state = emptyTeam();
    expect(
      applyTeamEvent(state, {
        type: "message.added",
        message: teamMessage("m1", "2026-12-01T00:00:00.000Z", "other"),
      }),
    ).toBe(state);
  });

  it("does not mutate the input state or its arrays", () => {
    const state: TeamSnapshot = {
      ...emptyTeam(["a", "b"]),
      tasks: [teamTask("b")],
      messages: [teamMessage("m1", "2026-12-01T00:00:02.000Z")],
    };
    const frozen = structuredClone(state);
    applyTeamEvent(state, { type: "task.upserted", task: teamTask("a") });
    applyTeamEvent(state, {
      type: "message.added",
      message: teamMessage("m0", "2026-12-01T00:00:01.000Z"),
    });
    expect(state).toEqual(frozen);
  });

  it("gives a deep-equal result when the same event is applied twice", () => {
    const events = [
      { type: "team.upserted", run: teamRun("run1", undefined, ["a"]) },
      { type: "task.upserted", task: teamTask("a") },
      { type: "message.added", message: teamMessage("m1", "2026-12-01T00:00:01.000Z") },
    ] as const;
    for (const event of events) {
      const once = applyTeamEvent(emptyTeam(["a"]), event);
      expect(applyTeamEvent(once, event)).toEqual(once);
    }
  });
});
