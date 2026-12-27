import type { ProviderAdapter, ProviderSession } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createTempDir, removeTempDirs } from "@tests/support/gitRepo.js";
import { SCRIPTED_CLI_CAPABILITIES, ScriptedCli } from "@tests/support/scriptedCli.js";

import { createThreadTestRig, type ThreadTestRig } from "./threadTestRig.js";

vi.setConfig({ testTimeout: 60_000 });

const WAIT_MS = 30_000;
const done = { type: "turn.terminal", status: "completed", sessionReusable: true } as const;

describe("a message that a client sends", () => {
  const rigs: ThreadTestRig[] = [];

  afterEach(async () => {
    for (const rig of rigs.splice(0)) await rig.close();
    removeTempDirs();
  });

  async function setUp(changes: (cli: ScriptedCli) => Partial<ProviderSession> = () => ({})) {
    const cli = new ScriptedCli();
    const capabilities = { ...SCRIPTED_CLI_CAPABILITIES, supportsSteer: true };
    const rig = createThreadTestRig({
      adapterFactory: (profile, fallback): ProviderAdapter => ({
        ...fallback,
        profile,
        capabilities: () => capabilities,
        open: async () => ({ ...cli.session(), capabilities, ...changes(cli) }),
      }),
    });
    rigs.push(rig);
    const project = await rig.projects.addProject({ path: createTempDir("chorus-proj-") });
    const thread = await rig.threads.create({
      projectId: project.id,
      profileId: "claude",
      model: { model: "opus" },
      mode: "ask",
      worktree: null,
    });
    const send = (
      text: string,
      delivery: "queue" | "steer" | "interrupt" = "queue",
      clientMessageId?: string,
    ) =>
      rig.threads.send(
        {
          threadId: thread.id,
          text,
          attachments: [],
          delivery,
          ...(clientMessageId === undefined ? {} : { clientMessageId }),
        },
        { fromOwner: true },
      );
    const until = (check: () => boolean) => rig.waitFor(check, WAIT_MS);
    const runs = () => rig.store.listRuns(thread.id, { limit: 10 });
    const notices = (runId: string) =>
      rig.store
        .listItems([runId])
        .flatMap(({ item }) => (item.type === "notice" ? [item.text] : []));
    return { rig, cli, threadId: thread.id, send, until, runs, notices };
  }

  it("is taken once when it comes twice with the same id, and stays the owner's", async () => {
    const { rig, cli, send, until, runs } = await setUp();
    const first = await send("deploy it", "queue", "m-1");
    const again = await send("deploy it", "queue", "m-1");
    expect(again).toEqual(first);

    await until(() => cli.sent.length === 1);
    cli.emit(done);
    await until(() => rig.store.getRun(first.runId)?.status === "completed");
    expect(await send("deploy it", "queue", "m-1")).toEqual(first);

    expect(runs()).toHaveLength(1);
    expect(runs()[0]).toMatchObject({ clientMessageId: "m-1", fromOwner: true });
    expect(cli.sent).toEqual(["deploy it"]);
  });

  it("is still known after its chat was archived", async () => {
    const { rig, cli, threadId, send, until } = await setUp();
    const first = await send("deploy it", "queue", "m-1");
    await until(() => cli.sent.length === 1);
    cli.emit(done);
    await until(() => rig.store.getThread(threadId)?.status === "idle");
    await rig.threads.update({ threadId, patch: { archived: true } });

    expect(await send("deploy it", "queue", "m-1")).toEqual(first);
    await expect(send("and more", "queue", "m-2")).rejects.toThrow("archived");
  });

  it("is a new one when the first was cancelled before it ran, and is taken once from then on", async () => {
    const { rig, cli, threadId, send, until, runs } = await setUp();
    await send("go");
    await until(() => cli.sent.length === 1);
    const cancelled = await send("deploy it", "queue", "m-1");
    await rig.threads.interrupt({ threadId });
    await until(() => rig.store.getThread(threadId)?.status === "stopped");

    const taken = await send("deploy it", "queue", "m-1");
    expect(taken).not.toEqual(cancelled);
    expect(await send("deploy it", "queue", "m-1")).toEqual(taken);
    await until(() => cli.sent.length === 2);
    cli.emit(done);
    await until(() => rig.store.getRun(taken.runId)?.status === "completed");
    expect(await send("deploy it", "queue", "m-1")).toEqual(taken);

    expect(cli.sent).toEqual(["go", "deploy it"]);
    expect(runs()).toHaveLength(3);
  });

  it("is a new one after a restart that cancelled the first in the queue", async () => {
    const { rig, cli, send, until } = await setUp();
    await send("go");
    await until(() => cli.sent.length === 1);
    const waiting = await send("deploy it", "queue", "m-1");
    rig.threads.recoverOnStartup();
    expect(rig.store.getRun(waiting.runId)?.status).toBe("interrupted");

    expect(await send("deploy it", "queue", "m-1")).not.toEqual(waiting);
  });

  it("is a new one when its id is another, or when it has none", async () => {
    const { send, runs } = await setUp();
    await send("deploy it", "queue", "m-1");
    await send("deploy it", "queue", "m-2");
    await send("deploy it");
    await send("deploy it");
    expect(runs()).toHaveLength(4);
  });

  it("joins a running turn once, also while the first copy is still on its way", async () => {
    const steered: string[] = [];
    let arrive = (): void => {};
    const { rig, cli, send, until, runs } = await setUp(() => ({
      steer: async ({ text }) => {
        steered.push(text);
        await new Promise<void>((resolve) => (arrive = resolve));
      },
    }));
    const { runId } = await send("go");
    await until(() => rig.store.getThread(rig.store.getRun(runId)!.threadId)?.status === "running");
    await until(() => cli.sent.length === 1);

    const first = send("mind the header", "steer", "m-1");
    const again = send("mind the header", "steer", "m-1");
    await until(() => steered.length > 0);
    arrive();
    expect(await Promise.all([first, again])).toEqual([{ runId }, { runId }]);
    expect(await send("mind the header", "steer", "m-1")).toEqual({ runId });

    expect(steered).toEqual(["mind the header"]);
    expect(runs()).toHaveLength(1);
  });

  it("is taken when the running turn does not answer the interrupt, which the chat says", async () => {
    const { rig, cli, send, until, notices } = await setUp(() => ({
      interrupt: async () => {
        throw new Error("The CLI did not answer the interrupt request in time");
      },
    }));
    const { runId: running } = await send("go");
    await until(() => cli.sent.length === 1);

    const { runId } = await send("push the release", "interrupt");

    expect(rig.store.getRun(runId)?.status).toBe("queued");
    expect(notices(running)).toEqual([
      "The turn at work could not be stopped: The CLI did not answer the interrupt request in time. The message sent after it runs once that turn has ended.",
    ]);
    cli.emit(done);
    await until(() => cli.sent.length === 2);
    expect(cli.sent[1]).toBe("push the release");
  });
});
