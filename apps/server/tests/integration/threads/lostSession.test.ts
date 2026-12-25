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

  async function openThread(forgetsAt: "open" | "first message") {
    const sent: string[] = [];
    const rig = createThreadTestRig({
      adapterFactory: (_profile, replay): ProviderAdapter => ({
        profile: replay.profile,
        capabilities: () => replay.capabilities(),
        probe: () => replay.probe(),
        readQuota: () => replay.readQuota(),
        open: async (options) => {
          if (options.resume !== undefined && forgetsAt === "open") throw new ProviderError(LOST);
          const session = await replay.open(options);
          if (options.resume !== undefined) return failingOnFirstMessage(session);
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

  it.each(["open", "first message"] as const)(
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
});
