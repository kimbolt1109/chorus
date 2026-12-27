import process from "node:process";

import { afterEach, describe, expect, it, vi } from "vitest";

import { createClaudeAdapter } from "@/infrastructure/providers/claude/claudeAdapter.js";
import { depsStub } from "@tests/support/adapterDepsStub.js";
import { createTempDir, createWorkspaceForTests, removeTempDirs } from "@tests/support/gitRepo.js";
import { ScriptedClaude } from "@tests/support/scriptedClaude.js";

import { createThreadTestRig, type ThreadTestRig } from "./threadTestRig.js";

const TASK = "task-1";
const AGENT = "agent-1";
const INNER_TASK = "task-2";
const INNER_AGENT = "agent-2";

describe("approvals of Claude's background agents", () => {
  const rigs: ThreadTestRig[] = [];

  afterEach(async () => {
    for (const rig of rigs.splice(0)) await rig.close();
    removeTempDirs();
  });

  /** A solo thread whose first turn has started an agent that goes on in the background. */
  async function setUp() {
    const cli = new ScriptedClaude();
    let sequence = 0;
    const git = createWorkspaceForTests();
    const rig = createThreadTestRig({
      git,
      adapterFactory: (profile, replay) =>
        profile.id !== "claude"
          ? replay
          : createClaudeAdapter(
              { ...profile, binaryPath: process.execPath },
              depsStub({
                dataDir: createTempDir("chorus-claude-"),
                newId: () => `control-${(sequence += 1)}`,
                spawn: () => cli,
              }),
            ),
    });
    rigs.push(rig);
    const project = await rig.projects.addProject({ path: createTempDir("chorus-proj-") });
    const thread = await rig.threads.create({
      projectId: project.id,
      profileId: "claude",
      model: { model: "haiku" },
      mode: "ask",
      worktree: null,
      message: { text: "start the agent", attachments: [] },
    });
    await rig.waitFor(() => cli.prompts() === 1);
    cli.init();
    cli.startAgent(TASK, AGENT);

    const threadId = thread.id;
    const status = () => rig.store.getThread(threadId)?.status;
    const runs = () => rig.store.listRuns(threadId, { limit: 10 }).toReversed();
    const request = () => rig.store.getRequest(threadId, "ask-1");
    const item = (id: string) =>
      rig.store
        .listItems(runs().map((run) => run.id))
        .map((entry) => entry.item)
        .find((entry) => entry.id === id);
    const endMainTurn = async () => {
      cli.endTurn("I started an agent.");
      await rig.waitFor(() => runs()[0]?.status === "completed");
    };
    const ask = async (taskId = TASK, agent = AGENT) => {
      cli.askToWrite(taskId, agent, "ask-1");
      await rig.waitFor(() => request()?.status === "open");
    };
    const answer = (optionId: string) =>
      rig.threads.respond({
        threadId,
        requestId: "ask-1",
        decision: { type: "option", optionId },
      });
    return { rig, git, cli, threadId, status, runs, request, item, endMainTurn, ask, answer };
  }

  for (const timing of ["before", "after"] as const) {
    it(`keeps an approval asked ${timing} the main turn's end open until the owner answers it`, async () => {
      const { rig, cli, threadId, status, runs, request, item, ...act } = await setUp();
      if (timing === "before") {
        await act.ask();
        await act.endMainTurn();
      } else {
        await act.endMainTurn();
        await act.ask();
      }

      expect(request()).toMatchObject({ status: "open", request: { title: "Write" } });
      expect(status()).toBe("waiting");
      expect(cli.answersTo("ask-1")).toEqual([]);
      expect(item("write-1")?.status).toBe("running");
      expect(await rig.threads.restThreadSession(threadId)).toBe(false);

      await act.answer("allow_once");
      expect(cli.answersTo("ask-1")).toMatchObject([
        { subtype: "success", response: { behavior: "allow", toolUseID: "write-1" } },
      ]);
      await rig.waitFor(() => status() === "idle");
      expect(request()?.status).toBe("answered");
      expect(await rig.threads.restThreadSession(threadId)).toBe(false);

      cli.writeDone(AGENT);
      cli.endAgent(TASK, AGENT, "completed");
      cli.init();
      cli.endTurn("The agent wrote the file.");
      await rig.waitFor(() => runs()[1]?.status === "completed");

      expect(item("write-1")?.status).toBe("completed");
      expect(item(AGENT)?.status).toBe("completed");
      expect(status()).toBe("idle");
      expect(await rig.threads.restThreadSession(threadId)).toBe(true);
    });
  }

  it("marks the change declined when the owner refuses it after the turn", async () => {
    const { rig, cli, request, item, ...act } = await setUp();
    await act.endMainTurn();
    await act.ask();

    await act.answer("reject_once");
    await rig.waitFor(() => item("write-1")?.status === "declined");

    expect(cli.answersTo("ask-1")).toMatchObject([{ response: { behavior: "deny" } }]);
    expect(request()?.status).toBe("answered");
  });

  it("keeps the change open that an agent's own agent asks for, and marks it declined", async () => {
    const { rig, cli, item, ...act } = await setUp();
    cli.startInnerAgent(INNER_TASK, INNER_AGENT, AGENT, false);
    await act.ask(INNER_TASK, INNER_AGENT);
    await act.endMainTurn();

    expect(item("write-1")?.status).toBe("running");
    await act.answer("reject_once");
    await rig.waitFor(() => item("write-1")?.status === "declined");
  });

  it("keeps an agent open that goes on after the agent that started it", async () => {
    const { rig, cli, runs, status, item, ...act } = await setUp();
    await act.endMainTurn();
    cli.startInnerAgent(INNER_TASK, INNER_AGENT, AGENT, true);
    cli.endAgent(TASK, AGENT, "completed");
    await act.ask(INNER_TASK, INNER_AGENT);

    expect(item(AGENT)?.status).toBe("completed");
    expect(item(INNER_AGENT)?.status).toBe("running");
    expect(item("write-1")?.status).toBe("running");
    expect(status()).toBe("waiting");

    await act.answer("allow_once");
    cli.writeDone(INNER_AGENT);
    cli.endAgent(INNER_TASK, INNER_AGENT, "completed");
    await rig.waitFor(() => item(INNER_AGENT)?.status === "completed");
    expect(item("write-1")?.status).toBe("completed");
    expect(runs()).toHaveLength(1);
  });

  it("stops the agents of a thread whose turn has ended", async () => {
    const { rig, cli, threadId, status, request, item, ...act } = await setUp();
    await act.endMainTurn();
    await act.ask();

    await rig.threads.interrupt({ threadId });
    expect(cli.controls("interrupt")).toHaveLength(1);
    cli.say({ type: "control_cancel_request", request_id: "ask-1" });
    cli.endAgent(TASK, AGENT, "stopped");
    await rig.waitFor(() => item("write-1")?.status === "interrupted");

    expect(request()?.status).toBe("cancelled");
    expect(cli.answersTo("ask-1")).toEqual([]);
    expect(item(AGENT)?.status).toBe("interrupted");
    expect(status()).toBe("idle");
    expect(await rig.threads.restThreadSession(threadId)).toBe(true);
  });

  it("shows a workflow as an agent at work, though no item of the thread is running", async () => {
    const { rig, cli, threadId, status, runs, item, ...act } = await setUp();
    cli.endAgent(TASK, AGENT, "completed");
    cli.setBackgroundTasks([{ task_id: "flow-1", task_type: "local_workflow" }]);
    await act.endMainTurn();
    await rig.waitFor(() => rig.store.getThread(threadId)?.agentsAtWork === 1);

    expect(status()).toBe("idle");
    const items = rig.store.listItems(runs().map((run) => run.id));
    expect(items.filter((entry) => entry.item.status === "running")).toEqual([]);
    await rig.threads.interrupt({ threadId });
    expect(cli.controls("interrupt")).toHaveLength(1);
    cli.setBackgroundTasks([]);
    await rig.waitFor(() => rig.store.getThread(threadId)?.agentsAtWork === 0);
  });

  it("clears the approval when the CLI takes it back as the main turn is stopped", async () => {
    const { rig, cli, threadId, status, runs, request, ...act } = await setUp();
    await act.ask();

    const stopping = rig.threads.interrupt({ threadId });
    cli.say({ type: "control_cancel_request", request_id: "ask-1" });
    cli.endAgent(TASK, AGENT, "stopped");
    await stopping;
    cli.endTurn("");
    await rig.waitFor(() => runs()[0]?.status === "interrupted");

    expect(request()?.status).toBe("cancelled");
    expect(status()).toBe("stopped");
  });

  it("clears the approval when the CLI says that nothing goes on any more", async () => {
    const { rig, cli, status, request, ...act } = await setUp();
    await act.endMainTurn();
    await act.ask();

    cli.setBackgroundTasks([]);
    await rig.waitFor(() => request()?.status === "cancelled", 1000);

    expect(cli.answersTo("ask-1")).toEqual([]);
    expect(status()).toBe("idle");
  });

  it("lets the owner go on in the thread while the approval stays open", async () => {
    const { rig, cli, threadId, status, runs, request, ...act } = await setUp();
    await act.endMainTurn();
    await act.ask();

    await rig.threads.send({ threadId, text: "and now?", attachments: [], delivery: "queue" });
    await rig.waitFor(() => cli.prompts() === 2);
    cli.endTurn("Still waiting for the agent.");
    await rig.waitFor(() => runs()[1]?.status === "completed");

    expect(request()?.status).toBe("open");
    expect(status()).toBe("waiting");
    await act.answer("allow_once");
    await rig.waitFor(() => status() === "idle");
  });

  it("shows the next turn as at work when the approval was answered before it had its message", async () => {
    const { rig, git, cli, threadId, status, runs, request, ...act } = await setUp();
    await act.endMainTurn();
    let prepare = () => {};
    const prepared = new Promise<void>((resolve) => {
      prepare = resolve;
    });
    vi.spyOn(git, "isRepository").mockImplementation(async () => {
      await prepared;
      return false;
    });

    await rig.threads.send({ threadId, text: "and now?", attachments: [], delivery: "queue" });
    await act.ask();
    expect(status()).toBe("waiting");
    await act.answer("allow_once");
    await rig.waitFor(() => status() === "starting", 1000).finally(prepare);
    await rig.waitFor(() => cli.prompts() === 2);

    await rig.waitFor(() => status() === "running");
    expect(runs()[1]?.status).toBe("running");
    expect(request()?.status).toBe("answered");
  });

  const endings = {
    "is closed": ({ rig, threadId }) => rig.threads.closeThreadSession(threadId),
    "is shut down with the server": ({ rig }) => rig.threads.shutdown(),
    "ends by itself": ({ cli }) => cli.terminate(),
  } satisfies Record<string, (thread: Awaited<ReturnType<typeof setUp>>) => Promise<unknown>>;

  for (const [how, end] of Object.entries(endings)) {
    it(`cancels the approval and ends the agent's work when the session ${how}`, async () => {
      const thread = await setUp();
      const { rig, status, runs, request, item } = thread;
      await thread.endMainTurn();
      await thread.ask();

      await end(thread);
      await rig.waitFor(() => request()?.status === "cancelled");

      expect(status()).toBe("idle");
      expect(item("write-1")?.status).toBe("interrupted");
      expect(item(AGENT)?.status).toBe("interrupted");
      expect(runs()[0]?.status).toBe("completed");
    });
  }

  for (const asking of [true, false]) {
    it(`ends the work of an agent ${asking ? "that was asking" : "that was not asking"} when the server was killed`, async () => {
      const { rig, status, runs, item, ...act } = await setUp();
      await act.endMainTurn();
      if (asking) await act.ask();

      rig.threads.recoverOnStartup();

      expect(item(AGENT)?.status).toBe("interrupted");
      expect(item("write-1")?.status).toBe(asking ? "interrupted" : undefined);
      expect(status()).toBe(asking ? "stopped" : "idle");
      expect(runs()[0]?.status).toBe("completed");
    });
  }
});
