import { existsSync } from "node:fs";

import type { Thread } from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createRepo, removeTempDirs } from "@tests/support/gitRepo.js";

import { createThreadTestRig, type ThreadTestRig } from "./threadTestRig.js";

/** A thread stored by a newer build, in a mode this one does not know. */
function asNewerBuildStores(thread: Thread): Thread {
  return { ...thread, id: "newer", mode: "from-2028" as Thread["mode"] };
}

describe("changes near a thread this build cannot read", () => {
  let rig: ThreadTestRig;

  beforeEach(() => {
    rig = createThreadTestRig();
  });
  afterEach(async () => {
    await rig.close();
    removeTempDirs();
  });

  async function threadWithWorktree(): Promise<Thread> {
    const project = await rig.projects.addProject({ path: createRepo().dir, name: "Source" });
    return rig.threads.create({
      projectId: project.id,
      profileId: "replay",
      model: { model: "replay-fast" },
      mode: "full",
      title: "Owner",
      worktree: {},
    });
  }

  it("keeps the worktree of a moved thread, since the unreadable one may use it", async () => {
    const thread = await threadWithWorktree();
    const target = await rig.projects.addProject({ path: createRepo().dir, name: "Target" });
    rig.store.transaction((tx) => tx.putThread(asNewerBuildStores(thread)));

    const moved = await rig.threads.move({
      threadId: thread.id,
      targetProjectId: target.id,
      keepWorktreeBranch: true,
    });

    expect(moved.projectId).toBe(target.id);
    expect(existsSync(thread.worktree?.path ?? "")).toBe(true);
    expect(rig.logs.map((entry) => entry.message)).toContain(
      "kept a worktree that another thread may use",
    );
  }, 30_000);

  it("refuses to remove the project the unreadable thread belongs to", async () => {
    const thread = await threadWithWorktree();
    rig.store.transaction((tx) => tx.putThread(asNewerBuildStores(thread)));

    expect(() => rig.projects.removeProject({ projectId: thread.projectId ?? "" })).toThrow(
      /threads row "newer"/,
    );
    expect(rig.store.getThread(thread.id)).not.toBeNull();
  }, 30_000);
});
