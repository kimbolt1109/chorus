import {
  ProviderError,
  type OpenSessionOptions,
  type ProviderAdapter,
  type ProviderSession,
} from "@chorus/core";
import { afterEach, describe, expect, it } from "vitest";

import { lostSessionFailure } from "@/domain/providers/lostSession.js";
import { createTempDir, removeTempDirs } from "@tests/support/gitRepo.js";

import { createThreadTestRig, type ThreadTestRig } from "./threadTestRig.js";

const rigs: ThreadTestRig[] = [];

afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.close();
  removeTempDirs();
});

type Open = (options: OpenSessionOptions) => Promise<ProviderSession>;

/** A chat whose first turn is over. */
async function openChat(wrap: (open: Open) => Open = (open) => open) {
  const rig = createThreadTestRig({
    clock: () => new Date().toISOString(),
    adapterFactory: (_profile, replay): ProviderAdapter => ({
      profile: replay.profile,
      capabilities: () => replay.capabilities(),
      probe: () => replay.probe(),
      readQuota: () => replay.readQuota(),
      open: wrap((options) => replay.open(options)),
    }),
  });
  rigs.push(rig);
  const project = await rig.projects.addProject({ path: createTempDir("chorus-proj-") });
  const { id: threadId } = await rig.threads.create({
    projectId: project.id,
    profileId: "replay",
    model: { model: "replay-fast" },
    mode: "full",
    worktree: null,
  });
  const say = async (text: string) => {
    const { runId } = await rig.threads.send({
      threadId,
      text,
      attachments: [],
      delivery: "queue",
    });
    await rig.waitFor(() => rig.store.getRun(runId)?.status === "completed");
  };
  await say("hello");
  const lines = () => rig.logs.filter(({ message }) => message === "a session came back from rest");
  return { rig, threadId, say, lines };
}

describe("a message to a session that was put to rest", () => {
  it("logs once which tool came back, that it resumed, and how long that took", async () => {
    const { rig, threadId, say, lines } = await openChat();
    await say("still open");
    expect(lines()).toEqual([]);

    expect(await rig.threads.restThreadSession(threadId)).toBe(true);
    await say("back again");
    await say("and once more");

    expect(lines()).toHaveLength(1);
    const fields = lines()[0]?.fields as Record<string, unknown>;
    expect(fields).toMatchObject({ threadId, resumed: true });
    expect(fields.tool).toBe("replay");
    expect(fields.startedMs).toBeGreaterThanOrEqual(0);
    expect(fields.answeredMs).toBeGreaterThanOrEqual(fields.startedMs as number);
  });

  it("says so when the tool no longer had the session", async () => {
    let forgets = false;
    const { rig, threadId, say, lines } = await openChat((open) => (options) => {
      if (forgets && options.resume !== undefined) {
        return Promise.reject(new ProviderError(lostSessionFailure("No such session")));
      }
      return open(options);
    });
    await rig.threads.restThreadSession(threadId);
    forgets = true;
    await say("back again");
    expect(lines().map(({ fields }) => fields?.resumed)).toEqual([false]);
  });
});
