import { afterEach, describe, expect, it } from "vitest";

import type { ReplayScenario } from "@/infrastructure/providers/replay/scenarios.js";
import { createTempDir, removeTempDirs } from "@tests/support/gitRepo.js";

import { createThreadTestRig, type ThreadTestRig } from "./threadTestRig.js";

/** A turn that stays open on a question until someone answers it, so timing never matters. */
const HOLD_OPEN: ReplayScenario = {
  id: "hold-open",
  title: "Hold open",
  match: "hold-open",
  steps: [
    {
      type: "question",
      title: "Keep the turn open",
      questions: [
        {
          id: "confirm",
          prompt: "Continue?",
          choices: ["yes"],
          multiSelect: false,
          allowFreeText: false,
        },
      ],
    },
    { type: "text", text: "done" },
  ],
};

describe("ThreadService interrupt (integration)", () => {
  const rigs: ThreadTestRig[] = [];

  function makeRig(): ThreadTestRig {
    const rig = createThreadTestRig({ replay: { scenarios: [HOLD_OPEN] } });
    rigs.push(rig);
    return rig;
  }

  afterEach(async () => {
    for (const rig of rigs.splice(0)) await rig.close();
    removeTempDirs();
  });

  async function holdOpenWithQueuedFollowUp(rig: ThreadTestRig, projectId: string, title: string) {
    const thread = await rig.threads.create({
      projectId,
      profileId: "replay",
      model: { model: "replay-fast" },
      mode: "full",
      title,
      worktree: null,
    });
    const active = await rig.threads.send({
      threadId: thread.id,
      text: "hold-open",
      attachments: [],
      delivery: "queue",
    });
    await rig.waitFor(() => rig.store.getThread(thread.id)?.status === "waiting");
    const queued = await rig.threads.send({
      threadId: thread.id,
      text: "follow-up after the stop",
      attachments: [],
      delivery: "queue",
    });
    expect(rig.store.getRun(queued.runId)?.status).toBe("queued");
    expect(rig.store.getThread(thread.id)?.queuedCount).toBe(1);
    return { thread, active, queued };
  }

  it("clears the queued runs so they do not restart the provider after the active turn stops", async () => {
    const rig = makeRig();
    const project = await rig.projects.addProject({ path: createTempDir("chorus-proj-") });
    const { thread, active, queued } = await holdOpenWithQueuedFollowUp(
      rig,
      project.id,
      "Stopped thread",
    );
    expect(rig.openCalls).toHaveLength(1);

    await rig.threads.interrupt({ threadId: thread.id });
    await rig.waitFor(
      () =>
        rig.store.getRun(active.runId)?.status === "interrupted" &&
        rig.store.getRun(queued.runId)?.status === "interrupted" &&
        rig.store.getThread(thread.id)?.status === "stopped",
    );

    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(rig.store.getThread(thread.id)?.queuedCount).toBe(0);
    expect(rig.store.getThread(thread.id)?.status).toBe("stopped");
    expect(rig.store.getRun(queued.runId)?.status).toBe("interrupted");
    expect(rig.store.listItems([queued.runId])).toEqual([]);
    expect(rig.openCalls).toHaveLength(1);
  });

  it("leaves the queued runs of other threads alone", async () => {
    const rig = makeRig();
    const project = await rig.projects.addProject({ path: createTempDir("chorus-proj-") });
    const stopped = await holdOpenWithQueuedFollowUp(rig, project.id, "Stopped thread");
    const bystander = await holdOpenWithQueuedFollowUp(rig, project.id, "Bystander thread");

    await rig.threads.interrupt({ threadId: stopped.thread.id });
    await rig.waitFor(() => rig.store.getRun(stopped.queued.runId)?.status === "interrupted");
    await rig.waitFor(() => rig.store.getThread(stopped.thread.id)?.status === "stopped");

    expect(rig.store.getRun(bystander.queued.runId)?.status).toBe("queued");
    expect(rig.store.getThread(bystander.thread.id)?.queuedCount).toBe(1);
    expect(rig.store.getThread(bystander.thread.id)?.status).toBe("waiting");
  });
});
