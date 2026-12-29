import { ConflictError, type ProviderCapabilities } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { replayCapabilities } from "@/infrastructure/providers/replay/replayCapabilities.js";
import { createTempDir, createWorkspaceForTests, removeTempDirs } from "@tests/support/gitRepo.js";

import { createThreadTestRig, type ThreadTestRig } from "./threadTestRig.js";

/** An agent whose mode and model are fixed when its session starts, like OpenCode or Qwen. */
const pinned = (): ProviderCapabilities => ({
  ...replayCapabilities(),
  supportsModeSwitch: false,
  supportsModelSwitch: false,
});

describe("a session that cannot switch mode or model", () => {
  const rigs: ThreadTestRig[] = [];

  afterEach(async () => {
    for (const rig of rigs.splice(0)) await rig.close();
    removeTempDirs();
  });

  /** A thread after its first turn, or, when `held`, while the files are being saved for it. */
  async function openThread(held = false) {
    const git = createWorkspaceForTests();
    const saving = { finish: (): void => {} };
    const save = vi.spyOn(git, "createCheckpoint");
    if (held) {
      vi.spyOn(git, "isRepository").mockResolvedValue(true);
      save.mockImplementation(
        () =>
          new Promise((resolve) => {
            saving.finish = () => resolve("saved");
          }),
      );
    }
    const rig = createThreadTestRig({
      git,
      adapterFactory: (_profile, replay) => ({
        profile: replay.profile,
        capabilities: pinned,
        probe: () => replay.probe(),
        readQuota: () => replay.readQuota(),
        open: async (options) =>
          Object.defineProperty(await replay.open(options), "capabilities", { value: pinned() }),
      }),
    });
    rigs.push(rig);
    const project = await rig.projects.addProject({ path: createTempDir("chorus-proj-") });
    const thread = await rig.threads.create({
      projectId: project.id,
      profileId: "replay",
      model: { model: "replay-fast" },
      mode: "full",
      worktree: null,
      message: { text: "ping", attachments: [] },
    });
    await rig.waitFor(() =>
      held ? save.mock.calls.length > 0 : rig.store.getThread(thread.id)?.status === "idle",
    );
    const send = async (text: string) => {
      const { runId } = await rig.threads.send({
        threadId: thread.id,
        text,
        attachments: [],
        delivery: "queue",
      });
      await rig.waitFor(() => rig.store.getRun(runId)?.status === "completed");
    };
    return { rig, threadId: thread.id, send, saving };
  }

  it("is reopened in the new mode, so a tighter mode really applies", async () => {
    const { rig, threadId, send } = await openThread();
    await rig.threads.update({ threadId, patch: { mode: "ask" } });
    await send("again");
    expect(rig.openCalls.map((call) => call.options.mode)).toEqual(["full", "ask"]);
  });

  it("is reopened with the new model", async () => {
    const { rig, threadId, send } = await openThread();
    await rig.threads.update({ threadId, patch: { model: { model: "replay-slow" } } });
    await send("again");
    expect(rig.openCalls.map((call) => call.options.model.model)).toEqual([
      "replay-fast",
      "replay-slow",
    ]);
  });

  it("opens in what was chosen while the files were being saved for its turn", async () => {
    const { rig, threadId, saving } = await openThread(true);
    await rig.threads.update({ threadId, patch: { mode: "ask", model: { model: "replay-slow" } } });
    saving.finish();
    await rig.waitFor(() => rig.store.getThread(threadId)?.status === "idle");
    expect(rig.openCalls.map(({ options }) => [options.mode, options.model.model])).toEqual([
      ["ask", "replay-slow"],
    ]);
  });

  it("is kept when neither changed", async () => {
    const { rig, send } = await openThread();
    await send("again");
    expect(rig.openCalls).toHaveLength(1);
  });
});

describe("a live session that cannot be switched up to full access", () => {
  const rigs: ThreadTestRig[] = [];

  afterEach(async () => {
    for (const rig of rigs.splice(0)) await rig.close();
    removeTempDirs();
  });

  it("takes full access from the next message, without an error", async () => {
    const rig = createThreadTestRig({
      adapterFactory: (_profile, replay) => ({
        profile: replay.profile,
        capabilities: () => replay.capabilities(),
        probe: () => replay.probe(),
        readQuota: () => replay.readQuota(),
        open: async (options) => {
          const session = await replay.open(options);
          session.setMode = (mode) =>
            mode === "full" && options.mode !== "full"
              ? Promise.reject(new ConflictError("full access needs a session started in it"))
              : Promise.resolve();
          return session;
        },
      }),
    });
    rigs.push(rig);
    const project = await rig.projects.addProject({ path: createTempDir("chorus-proj-") });
    const thread = await rig.threads.create({
      projectId: project.id,
      profileId: "replay",
      model: { model: "replay-fast" },
      mode: "ask",
      worktree: null,
      message: { text: "ping", attachments: [] },
    });
    await rig.waitFor(() => rig.store.getThread(thread.id)?.status === "idle");

    await expect(
      rig.threads.update({ threadId: thread.id, patch: { mode: "full" } }),
    ).resolves.toMatchObject({ mode: "full" });
    const { runId } = await rig.threads.send({
      threadId: thread.id,
      text: "again",
      attachments: [],
      delivery: "queue",
    });
    await rig.waitFor(() => rig.store.getRun(runId)?.status === "completed");

    expect(rig.openCalls.map((call) => call.options.mode)).toEqual(["ask", "full"]);
  });
});
