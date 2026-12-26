import type { PermissionMode, ProviderAdapter, RequestState } from "@chorus/core";
import { afterEach, describe, expect, it } from "vitest";

import type { ReplayScenario } from "@/infrastructure/providers/replay/scenarios.js";
import { aRequest } from "@tests/support/entities.js";
import { createTempDir, removeTempDirs } from "@tests/support/gitRepo.js";

import { createThreadTestRig, type ThreadTestRig } from "./threadTestRig.js";

/** A command the replay provider asks about in ask mode, unless it was told to always allow it. */
const GATED: ReplayScenario = {
  id: "gated",
  title: "Gated command",
  match: "gated",
  steps: [
    { type: "command", command: "pnpm run test", output: "ok\n", exitCode: 0 },
    { type: "text", text: "done" },
  ],
};

/** A turn that stays open on a question until someone answers it. */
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

const RESTRICTED = { withoutWriteAccess: true };

describe("turns sent by a device without write access", () => {
  const rigs: ThreadTestRig[] = [];

  afterEach(async () => {
    for (const rig of rigs.splice(0)) await rig.close();
    removeTempDirs();
  });

  /** The rig, every message that reached the provider, and the mode its session was in by then. */
  async function start() {
    const sent: string[] = [];
    const modes: PermissionMode[] = [];
    let opening: Promise<void> = Promise.resolve();
    /** Keeps sessions from finishing to open until the returned function is called. */
    const holdOpening = () => {
      let release = (): void => {};
      opening = new Promise<void>((resolve) => {
        release = resolve;
      });
      return release;
    };
    const recording = (replay: ProviderAdapter): ProviderAdapter => ({
      profile: replay.profile,
      capabilities: () => replay.capabilities(),
      probe: () => replay.probe(),
      readQuota: () => replay.readQuota(),
      open: async (options) => {
        await opening;
        const session = await replay.open(options);
        let { mode } = options;
        const setMode = session.setMode.bind(session);
        session.setMode = async (next) => {
          await setMode(next);
          mode = next;
        };
        const startTurn = session.startTurn.bind(session);
        session.startTurn = async (input) => {
          sent.push(input.text);
          modes.push(mode);
          await startTurn(input);
        };
        return session;
      },
    });
    const rig = createThreadTestRig({
      replay: { scenarios: [GATED, HOLD_OPEN] },
      adapterFactory: (_profile, replay) => recording(replay),
    });
    rigs.push(rig);
    const project = await rig.projects.addProject({ path: createTempDir("chorus-restricted-") });
    const create = (mode: PermissionMode, text?: string, options?: typeof RESTRICTED) =>
      rig.threads.create(
        {
          projectId: project.id,
          profileId: "replay",
          model: { model: "replay-fast" },
          mode,
          worktree: null,
          ...(text === undefined ? {} : { message: { text, attachments: [] } }),
        },
        options,
      );
    const send = (
      threadId: string,
      text: string,
      options?: typeof RESTRICTED,
      delivery: "queue" | "steer" = "queue",
    ) => rig.threads.send({ threadId, text, attachments: [], delivery }, options);
    const ended = (runId: string) =>
      rig.waitFor(() => {
        const status = rig.store.getRun(runId)?.status;
        return status === "completed" || status === "interrupted" || status === "failed";
      });
    const openRequest = async (threadId: string) => {
      const find = () => rig.store.listRequests(threadId, { status: "open" })[0];
      await rig.waitFor(() => find() !== undefined);
      return find()?.request.id ?? "";
    };
    /** Answers the question the HOLD_OPEN turn waits on. */
    const release = async (threadId: string) =>
      rig.threads.respond({
        threadId,
        requestId: await openRequest(threadId),
        decision: { type: "answers", answers: { confirm: "yes" } },
      });
    const itemsOf = (runId: string) => rig.store.listItems([runId]).map((entry) => entry.item);
    return { rig, sent, modes, holdOpening, create, send, ended, openRequest, release, itemsOf };
  }

  const unsent = (reason: RegExp) => [
    expect.objectContaining({
      type: "notice",
      level: "warning",
      text: expect.stringMatching(reason),
    }),
  ];

  it("are sent when nothing stands in the way", async () => {
    const { rig, sent, create, send, ended } = await start();
    const thread = await create("ask");

    const { runId } = await send(thread.id, "hello", RESTRICTED);
    await ended(runId);

    expect(rig.store.getRun(runId)?.status).toBe("completed");
    expect(sent).toEqual(["hello"]);
  });

  it("are dropped, unsent, once the thread was told to always allow something", async () => {
    const { rig, sent, create, send, ended, openRequest, itemsOf } = await start();
    const thread = await create("ask");
    const owner = await send(thread.id, "gated");
    await rig.threads.respond({
      threadId: thread.id,
      requestId: await openRequest(thread.id),
      decision: { type: "option", optionId: "allow_always" },
    });
    await ended(owner.runId);

    const { runId } = await send(thread.id, "gated again", RESTRICTED);
    await ended(runId);

    expect(rig.store.getRun(runId)?.status).toBe("interrupted");
    expect(rig.store.getThread(thread.id)?.status).toBe("stopped");
    expect(itemsOf(runId)).toEqual(unsent(/cannot drive an agent that was told to always allow/));
    expect(sent).toEqual(["gated"]);
  });

  it("are dropped, unsent, when an earlier answer cannot be read and may be a standing one", async () => {
    const { rig, sent, create, send, ended, itemsOf } = await start();
    const thread = await create("ask");
    const answered = aRequest({ threadId: thread.id, status: "answered" });
    // A newer build stored it, with a kind of answer this one does not know.
    const fromNewerBuild = { ...answered, decision: { type: "from-2028" } };
    rig.store.transaction((tx) => tx.putRequest(fromNewerBuild as unknown as RequestState));

    const { runId } = await send(thread.id, "hello", RESTRICTED);
    await ended(runId);

    expect(itemsOf(runId)).toEqual(unsent(/cannot drive an agent whose earlier answers/));
    expect(sent).toEqual([]);
  });

  it("are dropped when queued in ask mode and the thread is above it by the time they start", async () => {
    const { rig, sent, create, send, ended, release, itemsOf } = await start();
    const thread = await create("ask");
    await send(thread.id, "hold-open");
    const queued = await send(thread.id, "gated", RESTRICTED);
    const next = await send(thread.id, "the owner's own follow-up");

    await rig.threads.update({ threadId: thread.id, patch: { mode: "full" } });
    await release(thread.id);
    await ended(next.runId);

    expect(rig.store.getRun(queued.runId)?.status).toBe("interrupted");
    expect(itemsOf(queued.runId)).toEqual(unsent(/cannot drive an agent above ask mode/));
    // The queue goes on, and the run says the mode it really started in.
    expect(sent).toEqual(["hold-open", "the owner's own follow-up"]);
    expect(rig.store.getRun(next.runId)).toMatchObject({ status: "completed", mode: "full" });
  });

  it("reach a session in the mode the owner lowered it to while it was opening", async () => {
    const { rig, sent, modes, holdOpening, create, send, ended } = await start();
    const thread = await create("auto");
    const open = holdOpening();
    await send(thread.id, "the owner's first message");
    await rig.waitFor(() => rig.openCalls.length === 1);

    await rig.threads.update({ threadId: thread.id, patch: { mode: "ask" } });
    const viewer = await send(thread.id, "from a viewer", RESTRICTED);
    open();
    await ended(viewer.runId);

    expect(sent).toEqual(["the owner's first message", "from a viewer"]);
    expect(modes).toEqual(["ask", "ask"]);
    expect(rig.openCalls).toHaveLength(1);
  });

  it("are checked for the first message of a new thread too", async () => {
    const { rig, sent, create, ended, itemsOf } = await start();

    const thread = await create("full", "gated", RESTRICTED);
    const runId = rig.store.getThread(thread.id)?.lastRunId ?? thread.lastRunId ?? "";
    await rig.waitFor(() => rig.store.listRuns(thread.id, { limit: 1 })[0]?.status !== "queued");
    const [run] = rig.store.listRuns(thread.id, { limit: 1 });
    await ended(run?.id ?? runId);

    expect(itemsOf(run?.id ?? runId)).toEqual(unsent(/above ask mode/));
    expect(sent).toEqual([]);
  });

  it("are queued rather than steered into a turn already running", async () => {
    const { rig, sent, create, send, release, ended } = await start();
    const thread = await create("ask");
    const running = await send(thread.id, "hold-open");
    await rig.waitFor(() => rig.store.getThread(thread.id)?.status === "waiting");

    const steered = await send(thread.id, "also this", RESTRICTED, "steer");

    expect(steered.runId).not.toBe(running.runId);
    await release(thread.id);
    await ended(steered.runId);
    expect(sent).toEqual(["hold-open", "also this"]);
  });
});
