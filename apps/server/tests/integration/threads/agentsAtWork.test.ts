import type { RpcParams } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createRepo, removeTempDirs } from "@tests/support/gitRepo.js";
import { SCRIPTED_CLI_CAPABILITIES, ScriptedCli } from "@tests/support/scriptedCli.js";

import { createThreadTestRig, type ThreadTestRig } from "./threadTestRig.js";

vi.setConfig({ testTimeout: 60_000 });

const WAIT_MS = 30_000;
const DAY_MS = 24 * 3_600_000;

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
    let lateMs = 0;
    const rig = createThreadTestRig({
      clock: () => new Date(Date.now() + lateMs).toISOString(),
      adapterFactory: (profile, fallback) => ({
        ...fallback,
        profile,
        capabilities: () => SCRIPTED_CLI_CAPABILITIES,
        open: async () => cli.session(),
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
      { type: "turn.terminal", status: "completed", sessionReusable: true },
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
    const later = (ms: number) => void (lateMs += ms);
    return { rig, cli, project, threadId, runId, update, endAgents, agentStatus, later };
  }

  for (const [action, patch] of [
    ["archived", { archived: true }],
    ["settled", { lifecycle: "settled" }],
  ] as const) {
    it(`lets them finish when it is ${action}, and rests the session afterwards`, async () => {
      const { rig, cli, update, endAgents, agentStatus, later } = await setUp(["read the parser"]);
      await update(patch);
      later(DAY_MS);
      await rig.threads.sweepLifecycle();
      expect(cli.closes).toBe(0);
      expect(agentStatus()).toBe("running");

      await endAgents();
      later(DAY_MS);
      await rig.threads.sweepLifecycle();
      expect(cli.closes).toBe(1);
      expect(agentStatus()).toBe("completed");
    });

    it(`closes the session when it is ${action} with no more than a command at work`, async () => {
      const { cli, update } = await setUp([], 1);
      await update(patch);
      expect(cli.closes).toBe(1);
    });
  }

  const SWITCH: Patch = { profileId: "codex", model: { model: "gpt" } };

  it("refuses what would end them, and names them", async () => {
    const { rig, cli, threadId, runId, update } = await setUp(["read the parser", "write tests"]);
    const other = await rig.projects.addProject({ path: createRepo().dir });
    const atWork = '2 agents of this chat are still at work ("read the parser", "write tests")';
    const refusal = (action: string) => `${atWork}. Wait for them, or stop them, before ${action}.`;

    await expect(update(SWITCH)).rejects.toThrow(refusal("changing its account"));
    await expect(rig.threads.revert({ threadId, runId })).rejects.toThrow(
      refusal("putting its files back"),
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

  it("says to stop the turn while one runs", async () => {
    const { rig, cli, threadId, update } = await setUp(["read the parser"]);
    await rig.threads.send({ threadId, text: "more", attachments: [], delivery: "queue" });
    await rig.waitFor(() => cli.sent.length === 2, WAIT_MS);
    await expect(update(SWITCH)).rejects.toThrow(
      "Stop the running turn before changing its account",
    );
  });
});
