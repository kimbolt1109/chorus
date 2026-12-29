import { ProviderError } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { removeTempDirs } from "@tests/support/gitRepo.js";

import { createConversationRig, type ConversationRig } from "./conversationRig.js";

vi.setConfig({ testTimeout: 60_000 });

const WAIT_MS = 30_000;
const REFUSED = new ProviderError({
  class: "provider_error",
  message: "Model replay-slow is not available on your plan",
  retryable: false,
});

describe("a session that was opened but told nothing yet", () => {
  const rigs: ConversationRig[] = [];

  afterEach(async () => {
    for (const { rig } of rigs.splice(0)) await rig.close();
    removeTempDirs();
  });

  /** A conversation that has just moved to Codex, whose opening the test can hold up. */
  async function switched() {
    const codex = { opened: 0, release: null as (() => void) | null, refusesModel: false };
    let holdsOpening = false;
    const made = await createConversationRig({
      adapterFactory: (profile, replay) => ({
        profile: replay.profile,
        capabilities: () => replay.capabilities(),
        probe: () => replay.probe(),
        readQuota: () => replay.readQuota(),
        open: async (options) => {
          const session = await replay.open(options);
          if (profile.id !== "codex") return session;
          codex.opened += 1;
          if (holdsOpening) await new Promise<void>((resolve) => (codex.release = resolve));
          const setModel = session.setModel.bind(session);
          session.setModel = async (model) => {
            if (codex.refusesModel) throw REFUSED;
            await setModel(model);
          };
          return session;
        },
      }),
    });
    rigs.push(made);
    const { rig } = made;
    const { id: threadId } = await made.start("replay", "my secret word is BANANA");
    await made.switchTo(threadId, "codex");
    /** Sends a message whose session stays in its opening until `whileOpening` is over. */
    const sendAndHold = async (whileOpening: () => Promise<unknown>): Promise<string> => {
      holdsOpening = true;
      const sent = { threadId, text: "what is my word?", attachments: [], delivery: "queue" };
      const { runId } = await rig.threads.send({ ...sent, delivery: "queue" });
      await rig.waitFor(() => codex.release !== null, WAIT_MS);
      await whileOpening();
      holdsOpening = false;
      codex.release?.();
      await rig.waitFor(() => (rig.store.getRun(runId)?.endedAt ?? null) !== null, WAIT_MS);
      return rig.store.getRun(runId)!.status;
    };
    return { ...made, codex, threadId, sendAndHold };
  }

  it("is told the conversation by the next message when it refused the first one", async () => {
    const { rig, say, sent, refuseNext, threadId } = await switched();
    refuseNext();
    expect((await say(threadId, "what is my word?")).status).toBe("failed");
    await rig.threads.closeThreadSession(threadId);

    await say(threadId, "and now, what is my word?");

    expect(sent.at(-1)!.text).toContain("BANANA");
  });

  it("is told the conversation by the next message when it refused the model", async () => {
    const { rig, say, sent, codex, sendAndHold, threadId } = await switched();
    codex.refusesModel = true;
    const status = await sendAndHold(() =>
      rig.threads.update({ threadId, patch: { model: { model: "replay-slow" } } }),
    );
    expect(status).toBe("failed");
    codex.refusesModel = false;
    await rig.threads.closeThreadSession(threadId);

    await say(threadId, "and now, what is my word?");

    expect(sent.at(-1)!.text).toContain("BANANA");
  });

  it("is told the conversation by the next message when the first was stopped", async () => {
    const { rig, say, sent, sendAndHold, threadId } = await switched();
    expect(await sendAndHold(() => rig.threads.interrupt({ threadId }))).toBe("interrupted");

    await say(threadId, "and now, what is my word?");

    expect(sent.at(-1)!.text).toContain("BANANA");
  });

  it("may rest, since closing it loses nothing", async () => {
    const { rig, say, refuseNext, threadId } = await switched();
    refuseNext();
    await say(threadId, "what is my word?");
    expect(rig.threads.listActiveSessions()).toHaveLength(1);

    expect(await rig.threads.restThreadSession(threadId)).toBe(true);
  });

  it("is resumed like any other once it has taken a message", async () => {
    const { rig, say, sent, threadId } = await switched();
    await say(threadId, "what is my word?");
    const { nativeSessionId } = rig.store.getThread(threadId)!;
    expect(nativeSessionId).not.toBeNull();
    await rig.threads.closeThreadSession(threadId);

    await say(threadId, "and again?");

    expect(sent.at(-1)!.resume).toEqual({ nativeSessionId, fork: false });
    expect(sent.at(-1)!.text).toBe("and again?");
  });
});
