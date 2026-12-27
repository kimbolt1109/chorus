import type {
  AdapterEvent,
  ProviderAdapter,
  ProviderSession,
  TokenUsage,
  TurnItem,
} from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { WAKE_GRACE_MS } from "@/domain/threads/unattendedTurns.js";
import { createTempDir, removeTempDirs } from "@tests/support/gitRepo.js";
import { SCRIPTED_CLI_CAPABILITIES, ScriptedCli } from "@tests/support/scriptedCli.js";

import { createThreadTestRig, type ThreadTestRig } from "./threadTestRig.js";

const MINUTE = 60_000;
const realSetTimeout = globalThis.setTimeout;
const pause = (ms: number): Promise<void> => new Promise((done) => realSetTimeout(done, ms));

const THOUGHT = {
  type: "reasoning",
  status: "running",
  text: "Let me see",
  streaming: true,
} as const;
const COMMAND = {
  type: "command",
  status: "running",
  command: "npm test",
  outputTruncated: false,
} as const;
const message = (id: string, text: string): AdapterEvent => ({
  type: "item.updated",
  item: { id, type: "assistant_message", status: "completed", text, streaming: false },
});
const subagent = (status: TurnItem["status"], summary?: string): AdapterEvent => ({
  type: "item.updated",
  item: { id: "agent-1", type: "subagent", status, name: "explore", description: "", summary },
});
const done = (tokens?: TokenUsage): AdapterEvent => ({
  type: "turn.terminal",
  status: "completed",
  sessionReusable: true,
  ...(tokens === undefined ? {} : { tokens }),
});
const pending = (pendingCount: number): AdapterEvent => ({
  type: "background.updated",
  pendingCount,
});
const wake: AdapterEvent = { type: "turn.started", unprompted: true };
const approval: AdapterEvent = {
  type: "request.opened",
  request: {
    kind: "approval",
    id: "r1",
    subject: "command",
    title: "Bash",
    detail: "rm -rf build",
    options: [{ id: "allow_once", label: "Allow", kind: "allow_once" }],
    openedAt: "2026-12-26T00:00:00.000Z",
  },
};

describe("every turn ends or is shown", () => {
  const rigs: ThreadTestRig[] = [];

  afterEach(async () => {
    vi.useRealTimers();
    for (const rig of rigs.splice(0)) await rig.close();
    removeTempDirs();
  });

  async function setUp(changes: Partial<ProviderSession> = {}) {
    const cli = new ScriptedCli();
    const rig = createThreadTestRig({
      adapterFactory: (profile, fallback): ProviderAdapter =>
        profile.id !== "claude"
          ? fallback
          : {
              profile,
              capabilities: () => SCRIPTED_CLI_CAPABILITIES,
              probe: async () => fallback.probe(),
              readQuota: async () => null,
              open: async () => ({ ...cli.session(), ...changes }),
            },
    });
    rigs.push(rig);
    const project = await rig.projects.addProject({ path: createTempDir("chorus-proj-") });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    return { rig, cli, projectId: project.id };
  }

  /** Lets real file and process work finish without moving the fake clock. */
  async function until(check: () => boolean): Promise<void> {
    const deadline = performance.now() + 20_000;
    while (!check() && performance.now() < deadline) await pause(1);
    expect(check()).toBe(true);
  }
  const settle = (): Promise<void> => pause(100);

  async function soloTurn(rig: ThreadTestRig, cli: ScriptedCli, projectId: string) {
    const thread = await rig.threads.create({
      projectId,
      profileId: "claude",
      model: { model: "opus" },
      mode: "ask",
      worktree: null,
    });
    const { runId } = await rig.threads.send({
      threadId: thread.id,
      text: "go",
      attachments: [],
      delivery: "queue",
    });
    await until(() => cli.sent.length === 1);
    await settle();
    return { threadId: thread.id, runId };
  }

  async function teamTurn(rig: ThreadTestRig, cli: ScriptedCli, projectId: string) {
    const thread = rig.threads.createTeamThread({
      projectId,
      profileId: "claude",
      model: { model: "opus" },
      mode: "full",
      title: "worker",
      worktree: null,
      team: { runId: "team-1", taskId: "task-1", role: "worker" },
    });
    const abort = new AbortController();
    const result = { outcome: null as null | Awaited<ReturnType<typeof rig.threads.runTeamTurn>> };
    void rig.threads
      .runTeamTurn(thread.id, { text: "work", attachments: [] }, { signal: abort.signal })
      .then((outcome) => {
        result.outcome = outcome;
      });
    await until(() => cli.sent.length === 1);
    await settle();
    return { threadId: thread.id, result, abort };
  }

  const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  const runs = (rig: ThreadTestRig, threadId: string) =>
    rig.store.listRuns(threadId, { limit: 10 }).toReversed();
  const itemsOf = (rig: ThreadTestRig, runId: string) =>
    rig.store.listItems([runId]).map(({ item }) => item);

  it("fails a turn that says nothing for the limit and closes its session", async () => {
    const { rig, cli, projectId } = await setUp();
    const { threadId, runId } = await soloTurn(rig, cli, projectId);

    await wait(30 * MINUTE - 1);
    expect(rig.store.getRun(runId)?.status).toBe("running");
    await wait(1);
    await settle();

    expect(rig.store.getRun(runId)?.failure?.code).toBe("turn_idle_timeout");
    expect(rig.store.getThread(threadId)?.status).toBe("error");
    expect(cli.closes).toBe(1);
  });

  it("fails a turn whose start breaks off, and runs the next message", async () => {
    const { rig, cli, projectId } = await setUp();
    const { threadId } = await soloTurn(rig, cli, projectId);
    cli.emit(done());
    await until(() => rig.store.getThread(threadId)?.status === "idle");
    const send = (text: string) =>
      rig.threads.send({ threadId, text, attachments: [], delivery: "queue" });
    vi.spyOn(rig.git, "isRepository").mockImplementationOnce(async () => {
      vi.spyOn(rig.store, "getThread").mockImplementationOnce(() => {
        throw new Error("disk I/O error");
      });
      return false;
    });

    const { runId } = await send("two");
    await until(() => rig.store.getRun(runId)?.status === "failed");
    expect(rig.store.getThread(threadId)?.status).toBe("error");

    const next = await send("three");
    await until(() => cli.sent.length === 2);
    cli.emit(done());
    await until(() => rig.store.getRun(next.runId)?.status === "completed");
    expect(cli.sent).toEqual(["go", "three"]);
  });

  it("goes on to the next message when the stored turn of the one before it is gone", async () => {
    const { rig, cli, projectId } = await setUp();
    const { threadId } = await soloTurn(rig, cli, projectId);
    const send = (text: string) =>
      rig.threads.send({ threadId, text, attachments: [], delivery: "queue" });
    const lost = await send("two");
    const next = await send("three");
    const { getRun } = rig.store;
    vi.spyOn(rig.store, "getRun").mockImplementation((id) =>
      id === lost.runId ? null : getRun.call(rig.store, id),
    );

    cli.emit(done());
    await until(() => cli.sent.length === 2);
    cli.emit(done());
    await until(() => rig.store.getRun(next.runId)?.status === "completed");
    expect(cli.sent).toEqual(["go", "three"]);
    expect(rig.store.getThread(threadId)).toMatchObject({ status: "idle", queuedCount: 0 });
  });

  it("uses the limit from the preferences", async () => {
    const { rig, cli, projectId } = await setUp();
    rig.projects.updatePreferences({ patch: { turnIdleMinutes: 1 } });
    const { runId } = await soloTurn(rig, cli, projectId);

    await wait(MINUTE);
    await settle();

    expect(rig.store.getRun(runId)?.status).toBe("failed");
  });

  it("does not fail a turn that is waiting for an approval", async () => {
    const { rig, cli, projectId } = await setUp();
    const { runId } = await soloTurn(rig, cli, projectId);

    cli.emit(approval);
    await settle();
    await wait(24 * 60 * MINUTE);
    await settle();

    expect(rig.store.getRun(runId)?.status).toBe("waiting");
    expect(cli.closes).toBe(0);
  });

  it("keeps a turn whose CLI is still trying and stores nothing about it", async () => {
    const { rig, cli, projectId } = await setUp();
    const { threadId, runId } = await soloTurn(rig, cli, projectId);
    const stored = () => JSON.stringify([rig.store.getThread(threadId), rig.store.getRun(runId)]);
    const before = stored();

    await wait(20 * MINUTE);
    cli.emit({ type: "alive" });
    await settle();
    await wait(20 * MINUTE);
    await settle();

    expect(stored()).toBe(before);
    expect(itemsOf(rig, runId)).toEqual([]);
    cli.emit(done());
    await until(() => rig.store.getRun(runId)?.status === "completed");
    const ended = rig.logs.find(({ message }) => message === "turn ended")?.fields;
    expect(ended).toMatchObject({ threadId, runId, status: "completed" });
    // Real time, unlike the clock of the limits: the test itself let more than this pass.
    expect(ended?.longestSilenceMs).toBeGreaterThan(150);
  });

  it("stores a turn the CLI starts by itself, with its items and usage", async () => {
    const { rig, cli, projectId } = await setUp();
    const { threadId, runId } = await soloTurn(rig, cli, projectId);
    cli.emit(subagent("running"), pending(1), message("m1", "Launched."), done());
    await until(() => rig.store.getRun(runId)?.status === "completed");

    cli.emit(subagent("completed", "pong"), pending(0), wake, message("m2", "It said pong."));
    cli.emit(done({ inputTokens: 40, outputTokens: 7 }));
    await until(() => runs(rig, threadId)[1]?.status === "completed");

    const woken = runs(rig, threadId)[1]!;
    expect(woken.input).toEqual({ text: "", attachments: [] });
    expect(woken.tokens).toMatchObject({ inputTokens: 40, outputTokens: 7 });
    expect(itemsOf(rig, woken.id)).toMatchObject([{ id: "m2", text: "It said pong." }]);
    expect(rig.store.listUsageRecords("2000-01-01").map((record) => record.runId)).toContain(
      woken.id,
    );
    // The agent that finished between the two turns is completed where it was started.
    expect(itemsOf(rig, runId)).toContainEqual(
      expect.objectContaining({ id: "agent-1", status: "completed", summary: "pong" }),
    );
    expect(rig.store.getThread(threadId)?.status).toBe("idle");
  });

  it("keeps the newest output of an agent's command when the session closes, and ends it", async () => {
    const { rig, cli, projectId } = await setUp();
    const { threadId, runId } = await soloTurn(rig, cli, projectId);
    cli.emit(subagent("running"), pending(1), done());
    await until(() => rig.store.getRun(runId)?.status === "completed");
    const command = (outputPreview: string): AdapterEvent => ({
      type: "item.updated",
      item: {
        id: "build",
        type: "command",
        status: "running",
        command: "pnpm build",
        outputPreview,
        outputTruncated: false,
        parentItemId: "agent-1",
      },
    });
    cli.emit(command("one line"), command("one line, two lines"));
    await settle();

    await rig.threads.closeThreadSession(threadId);

    expect(itemsOf(rig, runId)).toMatchObject([
      { id: "agent-1", status: "interrupted" },
      { id: "build", status: "interrupted", outputPreview: "one line, two lines" },
    ]);
  });

  describe("a program that outlives its turn", () => {
    const server = (status: TurnItem["status"], outputPreview = ""): AdapterEvent => ({
      type: "item.updated",
      item: {
        id: "dev",
        type: "command",
        status,
        command: "npm run dev",
        outputPreview,
        outputTruncated: false,
      },
    });
    const programs = (pendingCount: number): AdapterEvent => ({
      type: "background.updated",
      pendingCount,
      agentCount: 0,
    });
    const failed: AdapterEvent = {
      type: "turn.terminal",
      status: "failed",
      failure: { class: "provider_error", message: "Overloaded", retryable: true },
      sessionReusable: true,
    };

    it("ends in the run that started it, not in the one that runs by then", async () => {
      const { rig, cli, projectId } = await setUp();
      const { threadId, runId } = await soloTurn(rig, cli, projectId);
      cli.emit(server("running"), programs(1), done());
      await until(() => rig.store.getRun(runId)?.status === "completed");
      expect(itemsOf(rig, runId)).toMatchObject([{ id: "dev", status: "running" }]);

      const next = await rig.threads.send({
        threadId,
        text: "and now?",
        attachments: [],
        delivery: "queue",
      });
      await until(() => cli.sent.length === 2);
      cli.emit(server("completed", "bye"), programs(0), message("m2", "Done."), done());
      await until(() => rig.store.getRun(next.runId)?.status === "completed");

      expect(itemsOf(rig, runId)).toMatchObject([
        { id: "dev", status: "completed", outputPreview: "bye" },
      ]);
      expect(itemsOf(rig, next.runId)).toMatchObject([{ id: "m2" }]);
    });

    it("is the only thing that a failed turn leaves running", async () => {
      const { rig, cli, projectId } = await setUp();
      const { runId } = await soloTurn(rig, cli, projectId);
      cli.emit(
        server("running"),
        { type: "item.updated", item: { ...THOUGHT, id: "thought" } },
        subagent("running"),
        { type: "item.updated", item: { ...COMMAND, id: "its-test", parentItemId: "agent-1" } },
        programs(1),
        failed,
      );
      await until(() => rig.store.getRun(runId)?.status === "failed");
      const running = itemsOf(rig, runId).filter(({ status }) => status === "running");
      expect(running.map(({ id }) => id)).toEqual(["dev"]);
    });

    it("still shows as running when its turn failed, and ends with the session", async () => {
      const { rig, cli, projectId } = await setUp();
      const { threadId, runId } = await soloTurn(rig, cli, projectId);
      cli.emit(message("m1", "Trying."), server("running"), programs(1), failed);
      await until(() => rig.store.getRun(runId)?.status === "failed");
      expect(itemsOf(rig, runId)).toContainEqual(
        expect.objectContaining({ id: "dev", status: "running" }),
      );

      await rig.threads.closeThreadSession(threadId);
      expect(itemsOf(rig, runId)).toContainEqual(
        expect.objectContaining({ id: "dev", status: "interrupted" }),
      );
    });

    it("is stopped by Stop when no turn runs", async () => {
      const { rig, cli, projectId } = await setUp();
      const { threadId, runId } = await soloTurn(rig, cli, projectId);
      cli.emit(server("running"), programs(1), done());
      await until(() => rig.store.getRun(runId)?.status === "completed");
      await rig.threads.interrupt({ threadId });
      expect(cli.stops).toEqual(["everything"]);
    });

    it("goes on when Stop names a turn that has just ended by itself", async () => {
      const { rig, cli, projectId } = await setUp();
      const { threadId, runId } = await soloTurn(rig, cli, projectId);
      cli.emit(server("running"), programs(1), done());
      await until(() => rig.store.getRun(runId)?.status === "completed");
      const next = await rig.threads.send({
        threadId,
        text: "and now?",
        attachments: [],
        delivery: "queue",
      });
      await until(() => cli.sent.length === 2);
      cli.emit(done());
      await until(() => rig.store.getRun(next.runId)?.status === "completed");

      await rig.threads.interrupt({ threadId, runId: next.runId });
      expect(cli.stops).toEqual([]);
    });

    it("is left out of a Stop that is meant for the running turn", async () => {
      const { rig, cli, projectId } = await setUp();
      const { threadId, runId } = await soloTurn(rig, cli, projectId);
      cli.emit(server("running"), programs(1));
      await until(() => itemsOf(rig, runId).length === 1);
      // The turn may end by itself before this reaches the CLI, also when the client names none.
      await rig.threads.interrupt({ threadId });
      expect(cli.stops).toEqual(["turn"]);
      await until(() => rig.store.getRun(runId)?.status === "interrupted");
    });
  });

  it("queues a message behind a turn the CLI started, without closing the session", async () => {
    const { rig, cli, projectId } = await setUp();
    const { threadId, runId } = await soloTurn(rig, cli, projectId);
    cli.emit(done());
    await until(() => rig.store.getRun(runId)?.status === "completed");
    cli.emit(wake);
    await until(() => runs(rig, threadId).length === 2);

    const next = await rig.threads.send({
      threadId,
      text: "and now?",
      attachments: [],
      delivery: "queue",
    });
    await settle();
    expect(rig.store.getRun(next.runId)?.status).toBe("queued");
    cli.emit(done());
    await until(() => cli.sent.length === 2);

    expect(cli.closes).toBe(0);
    expect(cli.opens).toBe(1);
  });

  it("stops a turn the CLI started by itself", async () => {
    const { rig, cli, projectId } = await setUp();
    const { threadId, runId } = await soloTurn(rig, cli, projectId);
    cli.emit(done());
    await until(() => rig.store.getRun(runId)?.status === "completed");
    cli.emit(wake);
    await until(() => runs(rig, threadId).length === 2);

    await rig.threads.interrupt({ threadId });
    await until(() => runs(rig, threadId)[1]?.status === "interrupted");

    expect(cli.stops).toEqual(["turn"]);
  });

  it("accepts a team turn only after its background agents and their follow-up", async () => {
    const { rig, cli, projectId } = await setUp();
    const { result } = await teamTurn(rig, cli, projectId);

    cli.emit(subagent("running"), pending(1), message("m1", "First."));
    cli.emit(done({ inputTokens: 10, outputTokens: 1 }));
    await settle();
    await wait(60 * MINUTE);
    expect(result.outcome).toBeNull();
    cli.emit(subagent("completed"), pending(0), wake, message("m2", "Last."));
    await wait(WAKE_GRACE_MS * 2);
    expect(result.outcome).toBeNull();
    cli.emit(done({ inputTokens: 5, outputTokens: 2 }));
    await until(() => result.outcome !== null);

    expect(result.outcome).toMatchObject({
      status: "completed",
      finalText: "First.\n\nLast.",
      tokens: { inputTokens: 15, outputTokens: 3 },
    });
  });

  it("accepts a team turn when its agents finish and no follow-up comes", async () => {
    const { rig, cli, projectId } = await setUp();
    const { result } = await teamTurn(rig, cli, projectId);

    cli.emit(pending(1), message("m1", "First."), done(), pending(0));
    await settle();
    await wait(WAKE_GRACE_MS - 1);
    expect(result.outcome).toBeNull();
    await wait(1);
    await until(() => result.outcome !== null);

    expect(result.outcome).toMatchObject({ status: "completed", finalText: "First." });
  });

  it("does not hold a team turn for a background shell command", async () => {
    const { rig, cli, projectId } = await setUp();
    const { result } = await teamTurn(rig, cli, projectId);

    cli.emit({ type: "background.updated", pendingCount: 1, agentCount: 0 }, done());
    await until(() => result.outcome !== null);

    expect(result.outcome?.status).toBe("completed");
  });

  it("puts a team worker to rest although a program of it still runs", async () => {
    const { rig, cli, projectId } = await setUp();
    const { threadId, result } = await teamTurn(rig, cli, projectId);
    cli.emit({ type: "background.updated", pendingCount: 1, agentCount: 0 }, done());
    await until(() => result.outcome !== null);

    expect(await rig.threads.restThreadSession(threadId)).toBe(true);
    expect(cli.closes).toBe(1);
  });

  it("does not put a team worker to rest while one of its agents works", async () => {
    const { rig, cli, projectId } = await setUp();
    const { threadId } = await teamTurn(rig, cli, projectId);
    cli.emit({ type: "background.updated", pendingCount: 2, agentCount: 1 }, done());
    await settle();
    expect(await rig.threads.restThreadSession(threadId)).toBe(false);
    expect(cli.closes).toBe(0);
  });

  it("fails a held team turn whose agents say nothing for the command limit", async () => {
    const { rig, cli, projectId } = await setUp();
    const { result } = await teamTurn(rig, cli, projectId);

    cli.emit(pending(1), message("m1", "First."), done());
    await settle();
    await wait(120 * MINUTE);
    await until(() => result.outcome !== null);

    expect(result.outcome).toMatchObject({
      status: "failed",
      failure: { code: "turn_idle_timeout" },
    });
    expect(cli.closes).toBe(1);
  });

  it("cancels a held team turn and closes the agents with it", async () => {
    const { rig, cli, projectId } = await setUp();
    const { result, abort } = await teamTurn(rig, cli, projectId);
    cli.emit(pending(1), done());
    await settle();

    abort.abort();
    await until(() => result.outcome !== null);

    expect(result.outcome?.status).toBe("interrupted");
    expect(cli.closes).toBe(1);
  });

  it("ends a cancelled team turn and its session when the CLI does not answer the interrupt", async () => {
    const { rig, cli, projectId } = await setUp({
      interrupt: async () => {
        throw new Error("The CLI did not answer the interrupt request in time");
      },
    });
    const { result, abort } = await teamTurn(rig, cli, projectId);

    abort.abort();
    await until(() => result.outcome !== null);
    await settle();

    expect(result.outcome?.status).toBe("interrupted");
    expect(cli.closes).toBe(1);
    expect(rig.logs).toContainEqual(
      expect.objectContaining({
        level: "warn",
        message: "a cancelled turn did not stop, so its session is closed",
      }),
    );
  });
});
