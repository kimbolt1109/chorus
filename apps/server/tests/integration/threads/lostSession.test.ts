import {
  ProviderError,
  type AdapterEvent,
  type Failure,
  type ProviderAdapter,
  type ProviderSession,
} from "@chorus/core";
import { afterEach, describe, expect, it } from "vitest";

import { createTempDir, removeTempDirs } from "@tests/support/gitRepo.js";

import { createThreadTestRig, type ThreadTestRig } from "./threadTestRig.js";

const LOST: Failure = {
  class: "validation_error",
  code: "resume_target_not_found",
  message: "No conversation found with this session ID",
  retryable: false,
};

/** Takes the session, then refuses the first message because the session does not exist. */
function refusingFirstMessage(session: ProviderSession): ProviderSession {
  session.startTurn = () => Promise.reject(new ProviderError(LOST));
  return session;
}

/** Accepts the turn, then reports that the session it resumed does not exist. */
function failingOnFirstMessage(session: ProviderSession): ProviderSession {
  let report = (): void => undefined;
  const asked = new Promise<void>((resolve) => {
    report = resolve;
  });
  async function* events(): AsyncGenerator<AdapterEvent> {
    await asked;
    yield { type: "turn.terminal", status: "failed", failure: LOST, sessionReusable: false };
  }
  session.startTurn = () => {
    report();
    return Promise.resolve();
  };
  return Object.defineProperty(session, "events", { value: events() });
}

describe("a session the CLI no longer has", () => {
  const rigs: ThreadTestRig[] = [];

  afterEach(async () => {
    for (const rig of rigs.splice(0)) await rig.close();
    removeTempDirs();
  });

  async function openThread(
    forgetsAt: "open" | "sending" | "first message",
    beforeReplacement?: (signal: AbortSignal | undefined) => Promise<void>,
  ) {
    const sent: string[] = [];
    let opened = 0;
    let held = beforeReplacement;
    const rig = createThreadTestRig({
      adapterFactory: (_profile, replay): ProviderAdapter => ({
        profile: replay.profile,
        capabilities: () => replay.capabilities(),
        probe: () => replay.probe(),
        readQuota: () => replay.readQuota(),
        open: async (options) => {
          opened += 1;
          if (options.resume === undefined && opened > 1 && held !== undefined) {
            const hold = held;
            held = undefined;
            await hold(options.signal);
          }
          if (options.resume !== undefined && forgetsAt === "open") throw new ProviderError(LOST);
          const session = await replay.open(options);
          if (options.resume !== undefined) {
            return forgetsAt === "sending"
              ? refusingFirstMessage(session)
              : failingOnFirstMessage(session);
          }
          const start = session.startTurn.bind(session);
          session.startTurn = (input) => {
            sent.push(input.text);
            return start(input);
          };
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
      mode: "full",
      worktree: null,
      message: { text: "remember the word pomelo", attachments: [] },
    });
    await rig.waitFor(() => rig.store.getThread(thread.id)?.status === "idle");
    return { rig, threadId: thread.id, sent };
  }

  it.each(["open", "sending", "first message"] as const)(
    "is replaced by a new one that is told the conversation, when it fails at %s",
    async (forgetsAt) => {
      const { rig, threadId, sent } = await openThread(forgetsAt);
      const forgotten = rig.store.getThread(threadId)?.nativeSessionId;
      await rig.threads.closeThreadSession(threadId);

      const { runId } = await rig.threads.send({
        threadId,
        text: "what was the word?",
        attachments: [],
        delivery: "queue",
      });
      await rig.waitFor(() => rig.store.getRun(runId)?.status === "completed");

      const resumed = rig.openCalls.map((call) => call.options.resume?.nativeSessionId);
      expect(resumed).toEqual([undefined, forgotten, undefined]);
      expect(sent.at(-1)).toContain("pomelo");
      expect(sent.at(-1)).toContain("what was the word?");
      expect(rig.store.getThread(threadId)?.nativeSessionId).not.toBe(forgotten);
      const notices = rig.store.listItems([runId]).filter(({ item }) => item.type === "notice");
      expect(notices).toHaveLength(1);
    },
  );

  it.each([
    ["queued behind a replacement that fails to start", "queue", "failed"],
    ["sent now while the replacement starts", "interrupt", "interrupted"],
  ] as const)("still runs a message %s", async (_name, delivery, firstStatus) => {
    let held = false;
    let fail: (error: Error) => void = () => undefined;
    const { rig, threadId } = await openThread("first message", (signal) => {
      held = true;
      return new Promise<void>((resolve, reject) => {
        fail = reject;
        signal?.addEventListener("abort", () => resolve());
      });
    });
    await rig.threads.closeThreadSession(threadId);
    const first = await rig.threads.send({
      threadId,
      text: "what was the word?",
      attachments: [],
      delivery: "queue",
    });
    await rig.waitFor(() => held);

    const second = await rig.threads.send({
      threadId,
      text: "never mind, say hello",
      attachments: [],
      delivery,
    });
    if (delivery === "queue") fail(new Error("the CLI would not start"));

    await rig.waitFor(() => rig.store.getRun(second.runId)?.status === "completed");
    expect(rig.store.getRun(first.runId)?.status).toBe(firstStatus);
  });
});
