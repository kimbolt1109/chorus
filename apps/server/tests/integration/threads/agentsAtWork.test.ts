import type { AdapterEvent, RpcParams, ShellEvent } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createRepo, removeTempDirs } from "@tests/support/gitRepo.js";
import { SCRIPTED_CLI_CAPABILITIES, ScriptedCli } from "@tests/support/scriptedCli.js";
import { RecordingSink } from "@tests/support/streams.js";

import { createThreadTestRig, type ThreadTestRig } from "./threadTestRig.js";

vi.setConfig({ testTimeout: 60_000 });

const WAIT_MS = 30_000;
const DAY_MS = 24 * 3_600_000;
const DONE = { type: "turn.terminal", status: "completed", sessionReusable: true } as const;
const ASKS: AdapterEvent = {
  type: "request.opened",
  request: {
    kind: "approval",
    id: "ask-1",
    subject: "command",
    title: "Bash",
    detail: "rm -rf build",
    options: [{ id: "allow_once", label: "Allow", kind: "allow_once" }],
    openedAt: "2026-12-27T00:00:00.000Z",
  },
};

type Patch = RpcParams<"threads.update">["patch"];

describe("a chat whose turn has ended while its agents go on", () => {
  const rigs: ThreadTestRig[] = [];

  afterEach(async () => {
    for (const rig of rigs.splice(0)) await rig.close();
    removeTempDirs();
  });

  /** One turn has ended. It left `agents` at work, by what they do, and `commands` in the shell. */
  async function setUp(agents: string[], commands = 0) {
    const cli = new ScriptedCli();
    /** Every session after the first has a CLI of its own. */
    const later: ScriptedCli[] = [];
    let lateMs = 0;
    const rig = createThreadTestRig({
      clock: () => new Date(Date.now() + lateMs).toISOString(),
      adapterFactory: (profile, fallback) => ({
        ...fallback,
        profile,
        capabilities: () => SCRIPTED_CLI_CAPABILITIES,
        open: async () => {
          if (cli.opens === 0) return cli.session();
          const next = new ScriptedCli();
          later.push(next);
          return next.session();
        },
      }),
    });
    rigs.push(rig);
    const project = await rig.projects.addProject({ path: createRepo().dir });
    const { id: threadId } = await rig.threads.create({
      projectId: project.id,
      profileId: "claude",
      model: { model: "opus" },
      mode: "ask",
      worktree: {},
    });
    const { runId } = await rig.threads.send({
      threadId,
      text: "go",
      attachments: [],
      delivery: "queue",
    });
    const until = (check: () => boolean) => rig.waitFor(check, WAIT_MS);
    const say = (status: "running" | "completed") =>
      agents.forEach((description, index) => {
        const item = { id: `agent-${index}`, type: "subagent", name: "Explore", description };
        cli.emit({ type: "item.updated", item: { ...item, type: "subagent", status } });
      });
    await until(() => cli.sent.length === 1);
    say("running");
    cli.emit(
      {
        type: "background.updated",
        pendingCount: agents.length + commands,
        agentCount: agents.length,
      },
      DONE,
    );
    await until(() => rig.store.getThread(threadId)?.status === "idle");
    const endAgents = async () => {
      say("completed");
      cli.emit({ type: "background.updated", pendingCount: commands, agentCount: 0 });
      await until(() => agentStatus() === "completed");
    };
    const agentStatus = () =>
      rig.store.listItems([runId]).find(({ item }) => item.id === "agent-0")?.item.status;
    const update = (patch: Patch) => rig.threads.update({ threadId, patch });
    const wait = (ms: number) => void (lateMs += ms);
    /** Sends a message to a new session and returns the notices of its run. */
    const sayAnew = async () => {
      const count = later.length;
      const next = await rig.threads.send({
        threadId,
        text: "and now?",
        attachments: [],
        delivery: "queue",
      });
      await until(() => later[count]?.sent.length === 1);
      later[count]?.emit(DONE);
      await until(() => rig.store.getRun(next.runId)?.status === "completed");
      return rig.store
        .listItems([next.runId])
        .flatMap(({ item }) => (item.type === "notice" ? [item.text] : []));
    };
    return { rig, cli, threadId, runId, update, endAgents, agentStatus, wait, sayAnew };
  }

  for (const [action, patch] of [
    ["archived", { archived: true }],
    ["settled", { lifecycle: "settled" }],
  ] as const) {
    it(`lets them finish when it is ${action}, and rests the session afterwards`, async () => {
      const { rig, cli, update, endAgents, agentStatus, wait } = await setUp(["read the parser"]);
      await update(patch);
      wait(DAY_MS);
      await rig.threads.sweepLifecycle();
      expect(cli.closes).toBe(0);
      expect(agentStatus()).toBe("running");

      await endAgents();
      wait(DAY_MS);
      await rig.threads.sweepLifecycle();
      expect(cli.closes).toBe(1);
      expect(agentStatus()).toBe("completed");
    });

    it(`closes the session of one that is ${action} once they are done, whatever a command does`, async () => {
      const { rig, cli, update, endAgents, wait } = await setUp(["read the parser"], 1);
      await update(patch);
      await endAgents();
      await rig.threads.sweepLifecycle();
      expect(cli.closes).toBe(0);

      cli.emit({ type: "turn.started", unprompted: true });
      await rig.waitFor(() => rig.store.listUnfinishedRuns().length === 1, WAIT_MS);
      wait(DAY_MS);
      await rig.threads.sweepLifecycle();
      expect(cli.closes).toBe(0);

      cli.emit(DONE);
      await rig.waitFor(() => rig.store.listUnfinishedRuns().length === 0, WAIT_MS);
      wait(DAY_MS);
      await rig.threads.sweepLifecycle();
      expect(cli.closes).toBe(1);
      expect(rig.threads.listActiveSessions()).toEqual([]);
    });

    it(`closes the session when it is ${action} with no more than a command at work`, async () => {
      const { cli, update } = await setUp([], 1);
      await update(patch);
      expect(cli.closes).toBe(1);
    });
  }

  it("comes back into the list when one of them asks the owner something", async () => {
    const { rig, cli, threadId, update } = await setUp(["read the parser"]);
    await update({ archived: true });
    const sink = new RecordingSink();
    rig.hub.subscribe("shell", null, sink);

    cli.emit(ASKS);
    await rig.waitFor(() => rig.store.getThread(threadId)?.status === "waiting", WAIT_MS);

    expect(rig.store.getThread(threadId)?.archived).toBe(false);
    const shown = sink.frames.flatMap((frame) =>
      frame.kind === "event" ? [frame.event as ShellEvent] : [],
    );
    expect(shown).toContainEqual({
      type: "thread.upserted",
      thread: expect.objectContaining({ id: threadId, archived: false, status: "waiting" }),
    });
    await rig.threads.respond({
      threadId,
      requestId: "ask-1",
      decision: { type: "option", optionId: "allow_once" },
    });
    expect(cli.closes).toBe(0);
  });

  it("ends them when it is archived although one of them asks something", async () => {
    const { rig, cli, threadId, update, agentStatus } = await setUp(["read the parser"]);
    cli.emit(ASKS);
    await rig.waitFor(() => rig.store.getThread(threadId)?.status === "waiting", WAIT_MS);

    await update({ archived: true });
    expect(cli.closes).toBe(1);
    expect(agentStatus()).toBe("interrupted");
    expect(rig.store.getRequest(threadId, "ask-1")?.status).toBe("cancelled");
    expect(rig.store.getThread(threadId)).toMatchObject({ archived: true, status: "idle" });
  });

  const SWITCH: Patch = { profileId: "codex", model: { model: "gpt" } };

  it("refuses what would end them, and names them", async () => {
    const { rig, cli, threadId, runId, update } = await setUp(["read the parser", "write tests"]);
    const other = await rig.projects.addProject({ path: createRepo().dir });
    const atWork = '2 agents of this chat are still at work ("read the parser", "write tests")';
    const refusal = (action: string) => `${atWork}. Wait for them, or stop them, before ${action}.`;

    await expect(update(SWITCH)).rejects.toThrow(refusal("changing its account"));
    await expect(rig.threads.revert({ threadId, runId })).rejects.toThrow(
      refusal("putting the files back"),
    );
    await expect(rig.threads.move({ threadId, targetProjectId: other.id })).rejects.toThrow(
      refusal("moving this thread"),
    );
    await expect(
      rig.threads.recoverWorktree({ threadId, strategy: "detach_to_project" }),
    ).rejects.toThrow(refusal("recovering the worktree"));
    expect(cli.closes).toBe(0);
  });

  it("goes on with it once they are done, also while a command still runs", async () => {
    const { rig, cli, threadId, runId, update, endAgents } = await setUp(["read the parser"], 1);
    await expect(update(SWITCH)).rejects.toThrow(
      'An agent of this chat is still at work ("read the parser"). Wait for it, or stop it, before changing its account.',
    );

    await endAgents();
    await rig.threads.revert({ threadId, runId });
    expect((await update(SWITCH)).profileId).toBe("codex");
    expect(cli.closes).toBe(1);
  });

  it("ends them for full access with the next message, and says what was ended", async () => {
    const { cli, update, agentStatus, sayAnew } = await setUp(["read the parser"], 2);
    await update({ mode: "full" });
    expect(await sayAnew()).toEqual([
      'The settings of this chat changed, which takes a new session. That ended what still ran in the background: an agent ("read the parser") and 2 commands.',
    ]);
    expect(cli.closes).toBe(1);
    expect(agentStatus()).toBe("interrupted");

    await update({ mode: "ask" });
    expect(await sayAnew()).toEqual([]);
  });

  it("shows clients how many there are, until they are done, stopped or cut off", async () => {
    const { rig, cli, threadId, endAgents } = await setUp(["read the parser", "write tests"], 1);
    const shown = () => rig.store.getThread(threadId)?.agentsAtWork;
    expect(shown()).toBe(2);
    await endAgents();
    expect(shown()).toBe(0);

    cli.emit({ type: "background.updated", pendingCount: 1 });
    await rig.waitFor(() => shown() === 1, WAIT_MS);
    await rig.threads.closeThreadSession(threadId);
    expect(shown()).toBe(0);

    rig.store.transaction((tx) => tx.putThread({ ...tx.getThread(threadId)!, agentsAtWork: 1 }));
    rig.threads.recoverOnStartup();
    expect(rig.store.getThread(threadId)).toMatchObject({ agentsAtWork: 0, status: "idle" });
  });

  it("says to stop the turn while one runs", async () => {
    const { rig, cli, threadId, update } = await setUp(["read the parser"]);
    await rig.threads.send({ threadId, text: "more", attachments: [], delivery: "queue" });
    await rig.waitFor(() => cli.sent.length === 2, WAIT_MS);
    await expect(update(SWITCH)).rejects.toThrow(
      "Stop the running turn before changing its account",
    );
  });
});
