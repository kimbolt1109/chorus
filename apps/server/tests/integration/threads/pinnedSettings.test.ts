import type { ProviderCapabilities } from "@chorus/core";
import { afterEach, describe, expect, it } from "vitest";

import { replayCapabilities } from "@/infrastructure/providers/replay/replayCapabilities.js";
import { createTempDir, removeTempDirs } from "@tests/support/gitRepo.js";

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

  async function openThread() {
    const rig = createThreadTestRig({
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
    await rig.waitFor(() => rig.store.getThread(thread.id)?.status === "idle");
    const send = async (text: string) => {
      const { runId } = await rig.threads.send({
        threadId: thread.id,
        text,
        attachments: [],
        delivery: "queue",
      });
      await rig.waitFor(() => rig.store.getRun(runId)?.status === "completed");
    };
    return { rig, threadId: thread.id, send };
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

  it("is kept when neither changed", async () => {
    const { rig, send } = await openThread();
    await send("again");
    expect(rig.openCalls).toHaveLength(1);
  });
});
