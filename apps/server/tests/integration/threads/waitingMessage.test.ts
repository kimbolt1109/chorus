import type { AdapterEvent, RunStatus } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createTempDir, removeTempDirs } from "@tests/support/gitRepo.js";
import { SCRIPTED_CLI_CAPABILITIES, ScriptedCli } from "@tests/support/scriptedCli.js";
import { RecordingSink } from "@tests/support/streams.js";

import { createThreadTestRig, type ThreadTestRig } from "./threadTestRig.js";

vi.setConfig({ testTimeout: 60_000 });

const IDLE_LIMIT_MS = 30 * 60_000;
const DONE: AdapterEvent = { type: "turn.terminal", status: "completed", sessionReusable: true };
const WAKE: AdapterEvent = { type: "turn.started", unprompted: true };
const BROKE: AdapterEvent = {
  type: "turn.terminal",
  status: "failed",
  failure: { class: "provider_error", message: "it broke", retryable: false },
  sessionReusable: false,
};

const realSetTimeout = globalThis.setTimeout;
const pause = (ms: number): Promise<void> => new Promise((done) => realSetTimeout(done, ms));

async function until(check: () => boolean): Promise<void> {
  const deadline = performance.now() + 20_000;
  while (!check() && performance.now() < deadline) await pause(2);
  expect(check()).toBe(true);
}

describe("a message that waits behind a turn the CLI started by itself", () => {
  const rigs: ThreadTestRig[] = [];

  afterEach(async () => {
    vi.useRealTimers();
    for (const rig of rigs.splice(0)) await rig.close();
    removeTempDirs();
  });

  /** The CLI has gone to work by itself while the files were saved for the owner's message. */
  async function setUp() {
    const clis: ScriptedCli[] = [];
    const rig = createThreadTestRig({
      adapterFactory: (profile, fallback) => ({
        ...fallback,
        profile,
        capabilities: () => SCRIPTED_CLI_CAPABILITIES,
        open: async () => {
          const cli = new ScriptedCli();
          clis.push(cli);
          return cli.session();
        },
      }),
    });
    rigs.push(rig);
    const project = await rig.projects.addProject({ path: createTempDir("chorus-proj-") });
    const { id: threadId } = await rig.threads.create({
      projectId: project.id,
      profileId: "claude",
      model: { model: "opus" },
      mode: "ask",
      worktree: null,
    });
    const send = async (text: string) => {
      const sent = { threadId, text, attachments: [], delivery: "queue" as const };
      return (await rig.threads.send(sent)).runId;
    };
    const status = (): string | undefined => rig.store.getThread(threadId)?.status;
    await send("go");
    await until(() => clis[0]?.sent.length === 1);
    const first = clis[0]!;
    first.emit(DONE);
    await until(() => status() === "idle");

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.spyOn(rig.git, "isRepository").mockImplementationOnce(async () => {
      first.emit(WAKE);
      await until(() => rig.store.listUnfinishedRuns().length === 2);
      return false;
    });
    const runId = await send("deploy it");
    await until(() => rig.store.listUnfinishedRuns().length === 2);
    await pause(50);
    expect(first.sent).toEqual(["go"]);
    return { rig, clis, first, threadId, runId, status };
  }

  const ends: Array<
    [how: string, end: (rig: ThreadTestRig, cli: ScriptedCli, id: string) => void]
  > = [
    ["its process ends", (_rig, cli) => cli.events.end()],
    ["that turn breaks for good", (_rig, cli) => cli.emit(BROKE)],
    ["Uriel closes its session", (rig, _cli, id) => void rig.threads.closeThreadSession(id)],
    [
      "it says nothing for the limit",
      () => void vi.advanceTimersByTimeAsync(IDLE_LIMIT_MS + 1_000),
    ],
  ];

  for (const [how, end] of ends) {
    it(`runs in a new session when ${how}`, async () => {
      const { rig, clis, first, threadId, runId, status } = await setUp();
      await rig.threads.update({ threadId, patch: { mode: "plan" } });
      end(rig, first, threadId);
      await until(() => clis[1]?.sent.length === 1);
      clis[1]!.emit(DONE);
      await until(() => status() === "idle");

      expect(clis.map(({ sent }) => sent)).toEqual([["go"], ["deploy it"]]);
      expect(rig.store.getRun(runId)).toMatchObject({ status: "completed", failure: null });
      expect(rig.store.listUnfinishedRuns()).toEqual([]);
      expect(rig.openCalls[1]?.options).toMatchObject({
        mode: "plan",
        resume: { nativeSessionId: "native-1", fork: false },
      });
    });
  }

  it("ends with it when the owner stops them, and is not shown as running again", async () => {
    const { rig, clis, threadId, runId, status } = await setUp();
    const sink = new RecordingSink();
    rig.hub.subscribe(`thread:${threadId}`, null, sink);
    await rig.threads.interrupt({ threadId });
    await until(() => status() === "stopped");
    await pause(50);

    expect(clis.map(({ sent }) => sent)).toEqual([["go"]]);
    const shown = rig
      .threadEvents(sink)
      .flatMap((event): RunStatus[] =>
        event.type === "run.upserted" && event.run.id === runId ? [event.run.status] : [],
      );
    expect(shown).toEqual(["interrupted"]);
  });
});
