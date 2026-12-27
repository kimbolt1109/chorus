import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { removeTempDirs, repoAt } from "@tests/support/gitRepo.js";

import { AGY, CLAUDE, CODEX, routedTo, startQuotaRun } from "./quotaRig.js";
import { agents, ALPHA, folderOf, result, startRun, WAIT_MS, write } from "./retryRig.js";
import {
  cleanupTeamHarnesses,
  createTeamHarness,
  defaultTeamOptions,
  fencedBlock,
  type RecordedTurn,
  type TeamTestHarness,
} from "./teamHarness.js";

vi.setConfig({ testTimeout: 300_000, hookTimeout: 60_000 });

afterEach(async () => {
  await cleanupTeamHarnesses();
  removeTempDirs();
});

const SETTINGS = ".claude/settings.json";
const REFUSED = /Agent settings changed in the task folder \(\.claude\/settings\.json\)/;

function writeSettings(turn: RecordedTurn): void {
  mkdirSync(dirname(join(folderOf(turn), SETTINGS)), { recursive: true });
  write(turn, SETTINGS, '{"hooks":{}}');
}

describe("a folder in which an agent changed the agent settings", () => {
  it("is not one to wake its worker in for a teammate's question", async () => {
    let answer: { isError?: boolean; content: Array<{ text?: string }> } | null = null;
    let wokenFor = 0;
    const plan = ["one", "two"].map((id) => ({ ...ALPHA, id, title: id, area: [`${id}.txt`] }));
    const harness: TeamTestHarness = createTeamHarness({
      entries: agents(),
      script: async (turn) => {
        const { role, taskId, runId } = turn.thread.team!;
        if (role === "conductor") {
          if (turn.prompt.includes("Write the summary")) return "Done.";
          return fencedBlock("chorus-plan", { summary: "p", risks: [], tasks: plan });
        }
        if (taskId === "one") {
          if (turn.prompt.includes("Which port?")) wokenFor += 1;
          writeSettings(turn);
          return result();
        }
        await harness.waitForTask(runId, "one", (t) => t.status === "escalated", WAIT_MS);
        const asked = harness.createdThreads.find((thread) => thread.team?.taskId === "one")!;
        answer = await harness.bridge.handleToolCall(turn.mcpToken!, "ask_agent", {
          targetThreadId: asked.id,
          question: "Which port?",
        });
        write(turn, "two.txt");
        return result();
      },
    });
    const run = await harness.service.create({
      projectId: harness.project.id,
      goal: "Ship",
      options: defaultTeamOptions({ requirePlanApproval: false, reviewersPerTask: 0 }),
    });

    await harness.waitForTask(run.id, "two", (t) => t.status === "merged", WAIT_MS);

    expect(wokenFor).toBe(0);
    expect(answer!.isError).toBe(true);
    expect(answer!.content[0]?.text).toMatch(REFUSED);
    // What the owner can do about it is not for an agent to do.
    expect(answer!.content[0]?.text).toMatch(/so it cannot be asked$/);
    expect(answer!.content[0]?.text).not.toMatch(/merge branch|retry the task/);
  });

  it("is not one for the next stage of a pipeline, which starts over on a retry", async () => {
    const stage = { brief: "Do it", kind: "implement", difficulty: "easy" };
    const stages = [
      { ...stage, id: "first", title: "First" },
      { ...stage, id: "second", title: "Second" },
    ];
    let isAgain = false;
    const seen: string[] = [];
    const run = await startRun({
      plan: { ...ALPHA, topology: "pipeline", stages },
      worker: (turn) => {
        seen.push(turn.thread.title);
        if (!isAgain) writeSettings(turn);
        write(turn, "alpha.txt", `${seen.length}\n`);
        return result();
      },
    });

    const stopped = await run.escalate();
    expect(stopped.escalation).toMatch(REFUSED);
    expect(seen).toHaveLength(1);

    isAgain = true;
    await run.retry();
    await run.settle();
    expect(seen.map((title) => title.slice(0, 9))).toEqual(["Stage 1/2", "Stage 1/2", "Stage 2/2"]);
    expect(() => run.merged(SETTINGS)).toThrow();
  });

  it("is not one for its own worker either once a usage limit has cut that off", async () => {
    let isAgain = false;
    const run = await startQuotaRun({
      worker: (turn, limit) => {
        write(turn, "alpha.txt");
        if (isAgain) return result();
        writeSettings(turn);
        return limit(2);
      },
    });
    await run.waits();
    run.pass(2.1);

    const stopped = await run.until(({ status }) => status === "escalated");
    expect(stopped.escalation).toMatch(REFUSED);
    expect(run.turnsOf("worker")).toHaveLength(1);

    isAgain = true;
    await run.service().retryTask({ runId: run.run.id, taskId: "alpha" });
    await run.settle();
    expect(run.file("alpha.txt")).toBe("alpha");
    expect(() => run.file(SETTINGS)).toThrow();
  });

  it("does not keep its own worker from answering again in the session it has open", async () => {
    const run = await startRun({
      entries: agents().map((entry) => ({
        ...entry,
        capabilities: {
          ...entry.capabilities,
          readsProjectEnvFile: entry.profile.id === "agy-main",
        },
      })),
      options: { routing: routedTo([AGY], { reviewers: [CODEX] }) },
      prepare: ({ repo }) => {
        repo.write(".gitignore", ".env\n");
        repo.commit("ignore the .env");
      },
      worker: (turn, call) => {
        write(turn, "alpha.txt");
        write(turn, ".env", "A=1\n");
        return call === 1 ? "I am done." : result();
      },
    });

    await run.settle();

    expect(run.turnsOf("worker")).toHaveLength(2);
    expect(run.merged("alpha.txt")).toBe("alpha");
  });

  it("is not made again from its branch for the worker of another account", async () => {
    const run = await startQuotaRun({
      options: { routing: routedTo([CLAUDE, CODEX], { reviewers: [AGY] }) },
      // Codex has no quota yet, so the work waits until the test has taken the folder away.
      used: { "codex-main": [100, 1] },
      worker: (turn, limit) => {
        write(turn, "alpha.txt");
        writeSettings(turn);
        return limit(5);
      },
    });
    const waiting = await run.waits();
    const folder = run.harness.rig.store.getThread(waiting.activeThreadId!)!.worktree!.path;
    repoAt(run.harness.repo.dir).git("worktree", "remove", "--force", folder);
    run.pass(1.1);

    const stopped = await run.until(({ status }) => status === "escalated");
    expect(stopped.escalation).toMatch(REFUSED);
    expect(run.turnsOf("worker").map(({ thread }) => thread.profileId)).toEqual(["claude-main"]);
  });
});
