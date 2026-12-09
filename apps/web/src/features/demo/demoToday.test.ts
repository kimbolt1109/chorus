import {
  TeamSnapshotSchema,
  ThreadSnapshotSchema,
  ThreadSchema,
  TeamRunSchema,
  describeGroup,
} from "@chorus/core";
import { describe, expect, it } from "vitest";

import { demoCouncilGroups } from "./demoCouncil";
import { createDemoData } from "./demoData";
import { demoTodayCall, type DemoTodayState } from "./demoToday";

function demoState(): DemoTodayState {
  const { shell, teams } = createDemoData();
  return { shell, threads: new Map(), teams };
}

describe("demo Today calls", () => {
  it("answers only the calls that start work", () => {
    expect(demoTodayCall("threads.list", {}, demoState())).toBeUndefined();
  });

  it("creates a thread with its first message and keeps it where the thread page reads it", () => {
    const state = demoState();
    const thread = demoTodayCall(
      "threads.create",
      {
        projectId: "chorus",
        profileId: "claude",
        model: { model: "opus-5.5" },
        mode: "ask",
        title: "Fix rounding",
        worktree: null,
        message: { text: "Fix rounding in the ledger export", attachments: [] },
      },
      state,
    );
    const parsed = ThreadSchema.parse(thread);
    expect(parsed).toMatchObject({
      id: "demo-thread-1",
      title: "Fix rounding",
      projectId: "chorus",
    });
    expect(state.shell.threads.some(({ id }) => id === parsed.id)).toBe(true);
    const snapshot = ThreadSnapshotSchema.parse(state.threads.get(parsed.id));
    expect(snapshot.items[0]?.item).toMatchObject({
      type: "user_message",
      text: "Fix rounding in the ledger export",
    });
    expect(snapshot.runs).toHaveLength(1);
  });

  it("creates a scratch thread without a project", () => {
    const thread = demoTodayCall(
      "threads.create",
      {
        projectId: null,
        profileId: "claude",
        model: { model: "opus-5.5" },
        mode: "ask",
        worktree: null,
      },
      demoState(),
    );
    expect(ThreadSchema.parse(thread)).toMatchObject({ projectId: null, scratch: true, title: "" });
  });

  it("creates a team run that the team page can open, with the group's options over the defaults", () => {
    const state = demoState();
    const before = state.teams.length;
    const run = demoTodayCall(
      "teams.create",
      { projectId: "chorus", goal: "Ship the export", options: { maxParallel: 5 } },
      state,
    );
    const parsed = TeamRunSchema.parse(run);
    expect(parsed).toMatchObject({
      goal: "Ship the export",
      status: "planning",
      projectId: "chorus",
    });
    expect(parsed.options.maxParallel).toBe(5);
    expect(state.teams).toHaveLength(before + 1);
    expect(TeamSnapshotSchema.safeParse(state.teams.at(-1)).success).toBe(true);
    expect(state.shell.teamRuns.some(({ id }) => id === parsed.id)).toBe(true);
  });

  it("accepts a write and refuses a call the contract would refuse", () => {
    expect(
      demoTodayCall(
        "files.write",
        { projectId: "chorus", path: "docs/adr/001-a.md", text: "x" },
        demoState(),
      ),
    ).toEqual({ ok: true, mtimeMs: expect.any(Number) });
    expect(
      demoTodayCall("files.write", { path: "docs/adr/001-a.md" }, demoState()),
    ).toBeUndefined();
    expect(demoTodayCall("teams.create", { projectId: "chorus" }, demoState())).toBeUndefined();
  });

  it("leaves one demo group that can run a team, so Today's Team mode can be tried", () => {
    const { shell } = createDemoData();
    const ready = demoCouncilGroups().filter(
      (group) => describeGroup(group, shell.providers).canRunTeam,
    );
    expect(ready.map((group) => group.name)).toEqual(["Thorough"]);
  });
});
