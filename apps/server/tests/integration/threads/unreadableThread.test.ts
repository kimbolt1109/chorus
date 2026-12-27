import { existsSync } from "node:fs";

import type { RequestState, Run, Thread } from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { aRequestWithId, aRun } from "@tests/support/entities.js";
import { createRepo, removeTempDirs } from "@tests/support/gitRepo.js";
import { SCRIPTED_CLI_CAPABILITIES, ScriptedCli } from "@tests/support/scriptedCli.js";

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

  it("takes a new message in a thread whose newest turn cannot be read", async () => {
    const thread = await rig.threads.create({
      projectId: null,
      profileId: "replay",
      model: { model: "replay-fast" },
      mode: "ask",
      worktree: null,
    });
    const newest = aRun({ id: "newer", threadId: thread.id, ordinal: 4 });
    rig.store.transaction((tx) => tx.putRun({ ...newest, mode: "from-2028" as Run["mode"] }));

    const { runId } = await rig.threads.send({
      threadId: thread.id,
      text: "hello",
      attachments: [],
      delivery: "queue",
    });
    await rig.waitFor(() => rig.store.getRun(runId)?.status === "completed");

    expect(rig.store.getRun(runId)?.ordinal).toBe(5);
  });

  describe("with an open request", () => {
    async function threadWithUnknownRequest(threads: ThreadTestRig, profileId: string) {
      const thread = await threads.threads.create({
        projectId: null,
        profileId,
        model: { model: "replay-fast" },
        mode: "ask",
        worktree: null,
      });
      const known = aRequestWithId("newer", { threadId: thread.id });
      const kind = "from-2028" as RequestState["request"]["kind"];
      threads.store.transaction((tx) =>
        tx.putRequest({ ...known, request: { ...known.request, kind } } as RequestState),
      );
      const { runId } = await threads.threads.send({
        threadId: thread.id,
        text: "hello",
        attachments: [],
        delivery: "queue",
      });
      return { threadId: thread.id, runId };
    }

    it("ends a turn", async () => {
      const { threadId, runId } = await threadWithUnknownRequest(rig, "replay");
      await rig.waitFor(() => rig.store.getRun(runId)?.status === "completed");
      expect(rig.store.getThread(threadId)?.status).toBe("idle");
    });

    it("stops waiting once the last request it can read is answered", async () => {
      const cli = new ScriptedCli();
      const scripted = createThreadTestRig({
        adapterFactory: (profile, replay) => ({
          ...replay,
          profile,
          capabilities: () => SCRIPTED_CLI_CAPABILITIES,
          open: async () => cli.session(),
        }),
      });
      try {
        const { threadId } = await threadWithUnknownRequest(scripted, "claude");
        const isNow = (status: Thread["status"]) =>
          scripted.waitFor(() => scripted.store.getThread(threadId)?.status === status);
        await isNow("running");
        const { request } = aRequestWithId("r1");
        cli.emit(
          { type: "background.updated", pendingCount: 1 },
          { type: "turn.terminal", status: "completed", sessionReusable: true },
          { type: "request.opened", request },
        );
        await isNow("waiting");
        cli.emit({ type: "request.resolved", requestId: "r1", outcome: "answered" });
        await isNow("idle");
        expect(scripted.threads.listActiveSessions()).toHaveLength(1);
      } finally {
        await scripted.close();
      }
    });
  });
});
