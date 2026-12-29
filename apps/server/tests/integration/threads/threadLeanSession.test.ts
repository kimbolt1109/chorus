import type { OpenSessionOptions, ProviderAdapter, TeamRole } from "@chorus/core";
import { afterEach, describe, expect, it } from "vitest";

import { createTempDir, removeTempDirs } from "@tests/support/gitRepo.js";

import { createThreadTestRig, type ThreadTestRig } from "./threadTestRig.js";

const ROLES: TeamRole[] = ["conductor", "worker", "reviewer", "judge", "resolver", "fixer"];

describe("lean team sessions (integration)", () => {
  const rigs: ThreadTestRig[] = [];

  function makeRig(): { rig: ThreadTestRig; leanCalls: Array<boolean | undefined> } {
    const leanCalls: Array<boolean | undefined> = [];
    const rig = createThreadTestRig({
      adapterFactory: (profile, fallback): ProviderAdapter => ({
        profile,
        capabilities: () => fallback.capabilities(),
        probe: () => fallback.probe(),
        readQuota: () => fallback.readQuota(),
        open: (options: OpenSessionOptions) => {
          leanCalls.push(options.lean);
          return fallback.open(options);
        },
      }),
    });
    rigs.push(rig);
    return { rig, leanCalls };
  }

  afterEach(async () => {
    for (const rig of rigs.splice(0)) {
      await rig.close();
    }
    removeTempDirs();
  });

  async function runOnePerRole(rig: ThreadTestRig): Promise<void> {
    const project = await rig.projects.addProject({ path: createTempDir("chorus-proj-") });
    for (const role of ROLES) {
      const thread = rig.threads.createTeamThread({
        projectId: project.id,
        profileId: "replay",
        model: { model: "replay-fast" },
        mode: role === "reviewer" || role === "judge" ? "plan" : "full",
        title: `${role} thread`,
        worktree: null,
        team: { runId: "team-run-1", taskId: "task-1", role },
      });
      const outcome = await rig.threads.runTeamTurn(thread.id, {
        text: "hello",
        attachments: [],
      });
      expect(outcome.status).toBe("completed");
    }
  }

  it("starts every non-conductor team role lean with default preferences, and the conductor full", async () => {
    const { rig, leanCalls } = makeRig();
    await runOnePerRole(rig);
    // Order follows ROLES: conductor, worker, reviewer, judge, resolver, fixer.
    expect(leanCalls).toEqual([undefined, true, true, true, true, true]);
  });

  it("starts no team session lean when leanTeamAgents is off", async () => {
    const { rig, leanCalls } = makeRig();
    rig.projects.updatePreferences({ patch: { leanTeamAgents: false } });
    await runOnePerRole(rig);
    expect(leanCalls).toHaveLength(6);
    expect(leanCalls.every((lean) => lean !== true)).toBe(true);
  });

  // The owner's deny and ask rules and the backend of "Use everywhere" are in their settings.
  it("keeps the user's settings in every lean team session", async () => {
    const { rig } = makeRig();
    await runOnePerRole(rig);
    expect(rig.openCalls.map(({ options }) => options.keepUserSettings)).toEqual([
      undefined,
      true,
      true,
      true,
      true,
      true,
    ]);
  });

  it("keeps the CLI's own notes from every role but the conductor, even when not lean", async () => {
    const { rig } = makeRig();
    rig.projects.updatePreferences({ patch: { leanTeamAgents: false } });
    await runOnePerRole(rig);
    expect(rig.openCalls.map(({ options }) => options.disableMemory)).toEqual([
      undefined,
      true,
      true,
      true,
      true,
      true,
    ]);
  });

  it("never starts a normal thread lean or without the CLI's own notes", async () => {
    const { rig, leanCalls } = makeRig();
    const project = await rig.projects.addProject({ path: createTempDir("chorus-proj-") });
    const thread = await rig.threads.create({
      projectId: project.id,
      profileId: "replay",
      model: { model: "replay-fast" },
      mode: "full",
      title: "Normal thread",
      worktree: null,
    });
    const run = await rig.threads.send({
      threadId: thread.id,
      text: "hello",
      attachments: [],
      delivery: "queue",
    });
    await rig.waitFor(() => rig.store.getRun(run.runId)?.status === "completed");
    expect(leanCalls).toEqual([undefined]);
    expect(rig.openCalls.map(({ options }) => options.disableMemory)).toEqual([undefined]);
  });

  it("applies a switch change to the next opened worker session without breaking its turn", async () => {
    const { rig, leanCalls } = makeRig();
    const project = await rig.projects.addProject({ path: createTempDir("chorus-proj-") });
    const thread = rig.threads.createTeamThread({
      projectId: project.id,
      profileId: "replay",
      model: { model: "replay-fast" },
      mode: "full",
      title: "Worker thread",
      worktree: null,
      team: { runId: "team-run-1", taskId: "task-1", role: "worker" },
    });
    const first = await rig.threads.runTeamTurn(thread.id, { text: "hello", attachments: [] });
    expect(first.status).toBe("completed");
    expect(leanCalls).toEqual([true]);

    await rig.threads.closeThreadSession(thread.id);
    rig.projects.updatePreferences({ patch: { leanTeamAgents: false } });

    const second = await rig.threads.runTeamTurn(thread.id, { text: "again", attachments: [] });
    expect(second.status).toBe("completed");
    expect(leanCalls).toEqual([true, undefined]);
  });
});
