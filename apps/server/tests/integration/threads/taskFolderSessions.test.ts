import { ConflictError } from "@chorus/core";
import { afterEach, describe, expect, it } from "vitest";

import { createTempDir, removeTempDirs } from "@tests/support/gitRepo.js";

import { createThreadTestRig, type ThreadTestRig } from "./threadTestRig.js";

describe("an agent in a team's task folder", () => {
  const rigs: ThreadTestRig[] = [];

  afterEach(async () => {
    for (const rig of rigs.splice(0)) await rig.close();
    removeTempDirs();
  });

  async function teamThread(role: "worker" | "conductor", inTaskFolder: boolean) {
    const rig = createThreadTestRig();
    rigs.push(rig);
    const project = await rig.projects.addProject({ path: createTempDir("chorus-proj-") });
    const worktree = inTaskFolder
      ? { path: createTempDir("chorus-wt-"), branch: "chorus/task", baseRef: "HEAD" }
      : null;
    const thread = rig.threads.createTeamThread({
      projectId: project.id,
      profileId: "replay",
      model: { model: "replay-fast" },
      mode: "full",
      title: "Team agent",
      worktree,
      team: { runId: "team-run-1", taskId: "task-1", role },
    });
    return { rig, threadId: thread.id };
  }

  const prompt = { text: "work", attachments: [] };

  it("keeps an 'always allow' to the session, since the folder is thrown away", async () => {
    const { rig, threadId } = await teamThread("worker", true);
    await rig.threads.runTeamTurn(threadId, prompt);
    expect(rig.openCalls.at(-1)?.options.sessionGrantsOnly).toBe(true);
  });

  it("leaves approvals alone for a team agent in the project folder itself", async () => {
    const { rig, threadId } = await teamThread("conductor", false);
    await rig.threads.runTeamTurn(threadId, prompt);
    expect(rig.openCalls.at(-1)?.options.sessionGrantsOnly).toBeUndefined();
  });

  it("is not started for a turn that its folder forbids, but goes on in the session it has", async () => {
    const { rig, threadId } = await teamThread("worker", true);
    const beforeOpen = () => Promise.reject(new ConflictError("Agent settings changed"));
    await rig.threads.runTeamTurn(threadId, prompt);

    const inSession = await rig.threads.runTeamTurn(threadId, prompt, { beforeOpen });
    expect(inSession.status).toBe("completed");
    expect(rig.openCalls).toHaveLength(1);

    await rig.threads.closeThreadSession(threadId);
    const reopened = await rig.threads.runTeamTurn(threadId, prompt, { beforeOpen });
    expect(reopened).toMatchObject({
      status: "failed",
      failure: { message: "Agent settings changed", retryable: false },
    });
    expect(rig.openCalls).toHaveLength(1);
  });

  it("runs no hooks for a turn that asks for none", async () => {
    const { rig, threadId } = await teamThread("worker", true);
    await rig.threads.runTeamTurn(threadId, prompt, { disableHooks: true });
    expect(rig.openCalls.at(-1)?.options.disableHooks).toBe(true);
  });
});
