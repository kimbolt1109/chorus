import {
  ConflictError,
  ProviderError,
  type ModelSelection,
  type PermissionMode,
  type ProviderSession,
} from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createTempDir, removeTempDirs } from "@tests/support/gitRepo.js";

import { createThreadTestRig, type ThreadTestRig } from "./threadTestRig.js";

vi.setConfig({ testTimeout: 60_000 });

const WAIT_MS = 30_000;
const FAST = { model: "replay-fast" };
const SLOW = { model: "replay-slow" };
const REFUSED = new ProviderError({
  class: "provider_error",
  message: "Model replay-slow is not available on your plan",
  retryable: false,
});

describe("a model or mode chosen for a live session", () => {
  const rigs: ThreadTestRig[] = [];

  afterEach(async () => {
    for (const rig of rigs.splice(0)) await rig.close();
    removeTempDirs();
  });

  /** A CLI that opens when told to, and answers a change of model or mode as `answer` says. */
  async function start(answer: (asked: string, session: ProviderSession) => Promise<void>) {
    const log: string[] = [];
    let opened: Promise<void> = Promise.resolve();
    const rig = createThreadTestRig({
      adapterFactory: (_profile, replay) => ({
        profile: replay.profile,
        capabilities: () => replay.capabilities(),
        probe: () => replay.probe(),
        readQuota: () => replay.readQuota(),
        open: async (options) => {
          log.push(`open ${options.model.model} ${options.mode}`);
          await opened;
          const session = await replay.open(options);
          const { setModel, setMode, startTurn } = session;
          session.setModel = async (model: ModelSelection) => {
            log.push(`model ${model.model}`);
            await answer(model.model, session);
            await setModel.call(session, model);
          };
          session.setMode = async (mode: PermissionMode) => {
            log.push(`mode ${mode}`);
            await answer(mode, session);
            await setMode.call(session, mode);
          };
          session.startTurn = (input) => {
            log.push(`turn ${input.text}`);
            return startTurn.call(session, input);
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
      model: FAST,
      mode: "edits",
      worktree: null,
    });
    const send = async (text: string) =>
      (await rig.threads.send({ threadId: thread.id, text, attachments: [], delivery: "queue" }))
        .runId;
    const end = async (runId: string) => {
      await rig.waitFor(() => (rig.store.getRun(runId)?.endedAt ?? null) !== null, WAIT_MS);
      return rig.store.getRun(runId)!;
    };
    return {
      rig,
      log,
      send,
      end,
      say: async (text: string) => end(await send(text)),
      change: (patch: { model?: ModelSelection; mode?: PermissionMode }) =>
        rig.threads.update({ threadId: thread.id, patch }),
      thread: () => rig.store.getThread(thread.id)!,
      holdOpening: () => {
        let release = (): void => {};
        opened = new Promise((resolve) => {
          release = resolve;
        });
        return release;
      },
    };
  }

  const accepts = () => Promise.resolve();

  it("reaches the first turn when it was chosen while the session was opening", async () => {
    const { rig, log, send, end, change, holdOpening } = await start(accepts);
    const open = holdOpening();
    const runId = await send("first");
    await rig.waitFor(() => log.length === 1, WAIT_MS);
    await change({ model: SLOW, mode: "ask" });
    open();

    expect(await end(runId)).toMatchObject({ status: "completed", model: SLOW, mode: "ask" });
    expect(log.slice(0, 1)).toEqual(["open replay-fast edits"]);
    expect(log.slice(1, 3).sort()).toEqual(["mode ask", "model replay-slow"]);
    expect(log.slice(3)).toEqual(["turn first"]);
  });

  it("is not sent again before every turn", async () => {
    const { log, say, change } = await start(accepts);
    await say("one");
    await change({ model: SLOW });
    await say("two");
    await say("three");
    expect(log).toEqual([
      "open replay-fast edits",
      "turn one",
      "model replay-slow",
      "turn two",
      "turn three",
    ]);
  });

  it("goes back to what runs, with the CLI's words, when the CLI refuses it at once", async () => {
    const { log, say, change, thread } = await start(() => Promise.reject(REFUSED));
    await say("one");
    await expect(change({ model: SLOW })).rejects.toThrow(/not available on your plan/);

    expect(thread().model).toEqual(FAST);
    expect(await say("two")).toMatchObject({ status: "completed", model: FAST });
    expect(log.filter((line) => line.startsWith("open"))).toHaveLength(1);
  });

  it("fails the next turn, and goes back to what runs, when the CLI only refuses it then", async () => {
    let turnRunning = true;
    const { rig, log, send, end, say, change, thread } = await start(() =>
      turnRunning ? Promise.resolve() : Promise.reject(REFUSED),
    );
    const first = await send("write a long story");
    await rig.waitFor(() => thread().status === "running", WAIT_MS);
    await change({ model: SLOW });
    await end(first);
    turnRunning = false;

    const second = await say("two");
    expect(second).toMatchObject({
      status: "failed",
      failure: { message: "Model replay-slow is not available on your plan" },
    });
    expect(thread().model).toEqual(FAST);
    expect(log).not.toContain("turn two");

    expect(await say("three")).toMatchObject({ status: "completed", model: FAST });
    expect(log.filter((line) => line.startsWith("open"))).toHaveLength(1);
  });

  it("opens a new session with it when the old one is dead", async () => {
    const { log, say, change, thread } = await start((_asked, session) =>
      session.close().then(() => Promise.reject(new ConflictError("the session is closed"))),
    );
    await say("one");
    await change({ model: SLOW }).catch(() => undefined);

    expect(await say("two")).toMatchObject({ status: "completed", model: SLOW });
    expect(thread().model).toEqual(SLOW);
    expect(log.filter((line) => line.startsWith("open"))).toEqual([
      "open replay-fast edits",
      "open replay-slow edits",
    ]);
  });
});
