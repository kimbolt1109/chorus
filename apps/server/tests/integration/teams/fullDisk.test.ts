import type { PlannedTask, ReviewVerdict, TeamOptions, TeamTask } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { removeTempDirs } from "@tests/support/gitRepo.js";
import { aTeamRun, aTeamTask } from "@tests/support/entities.js";
import { onSmallDisk } from "@tests/support/smallDisk.js";

import { REJECT } from "./panelRig.js";
import { AGY, CLAUDE, CODEX, routedTo, startQuotaRun } from "./quotaRig.js";
import { agents, ALPHA, failed, PASS, result, write, type Reply } from "./retryRig.js";
import {
  cleanupTeamHarnesses,
  createTeamHarness,
  defaultTeamOptions,
  fencedBlock,
  type RecordedTurn,
  type TeamTestHarness,
} from "./teamHarness.js";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });

afterEach(async () => {
  await cleanupTeamHarnesses();
  removeTempDirs();
});

const WAIT_FOR_MS = 60_000;

/** Makes every record of the run too large for the pages that a full disk still has. */
const LONG = "a long text ".repeat(800);

type Agent = "plan" | "summary" | "worker" | "fix" | "reviewer" | "judge";

interface FullDiskRun {
  /** Whose turn the disk fills in, or `merge` for git's. */
  at: Agent | "merge" | "none";
  plan?: Partial<PlannedTask>;
  options?: Partial<TeamOptions>;
  answer?: (agent: Agent, turn: RecordedTurn) => Reply | undefined;
}

function agentOf({ thread, prompt, turnIndex }: RecordedTurn): Agent {
  const role = thread.team?.role;
  if (role === "conductor") return prompt.includes("Write the summary") ? "summary" : "plan";
  if (role === "worker") return turnIndex === 1 ? "worker" : "fix";
  return role === "judge" ? "judge" : "reviewer";
}

/** A run of one task. The disk is full from one agent's turn on until the test makes room. */
async function startOnSmallDisk({ at, plan, options, answer }: FullDiskRun) {
  const agentTurns: Agent[] = [];
  let fill = (): void => undefined;
  const filled = new Promise<void>((resolve) => {
    fill = () => {
      disk.fill();
      resolve();
    };
  });
  const usual = (agent: Agent, turn: RecordedTurn): Reply => {
    if (agent === "summary") return "Done.";
    if (agent === "plan") {
      const tasks = [{ ...ALPHA, brief: LONG, ...plan }];
      return fencedBlock("chorus-plan", { summary: "One", risks: [], tasks });
    }
    if (agent === "reviewer") return fencedBlock("chorus-verdict", PASS);
    if (agent === "judge") {
      return fencedBlock("chorus-judge", { winner: "A", reasons: "r", synthesis: "", scores: [] });
    }
    write(turn, "alpha.txt", `${agent}\n`);
    return result();
  };
  const disk = onSmallDisk((): TeamTestHarness =>
    createTeamHarness({
      entries: agents(),
      script: (turn) => {
        const agent = agentOf(turn);
        agentTurns.push(agent);
        if (agent === at && agentTurns.filter((entry) => entry === at).length === 1) fill();
        return answer?.(agent, turn) ?? usual(agent, turn);
      },
    }),
  );
  const { opened: harness, makeRoom } = disk;
  if (at === "merge") {
    const { merge } = harness.git;
    harness.git.merge = (...args) => {
      fill();
      return merge(...args);
    };
  }
  const { service, rig } = harness;
  const run = await service.create({
    projectId: harness.project.id,
    goal: LONG,
    options: defaultTeamOptions({ requirePlanApproval: false, reviewersPerTask: 1, ...options }),
  });
  const task = () => rig.store.listTeamTasks(run.id)[0];
  return {
    harness,
    disk,
    service,
    run,
    task,
    agentTurns,
    isFull: filled,
    /** Resolves once the disk has been full for a while and has room again. */
    diskHasRoom: async () => {
      await filled;
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      makeRoom();
    },
    until: (status: string) =>
      harness.waitForRun(run.id, (entry) => entry.status === status, WAIT_FOR_MS),
    escalated: () =>
      harness.waitForTask(run.id, "alpha", ({ status }) => status === "escalated", WAIT_FOR_MS),
  };
}

const rejectOnce = () => {
  let reviews = 0;
  return (agent: Agent) => {
    if (agent !== "reviewer") return undefined;
    reviews += 1;
    return reviews === 1 ? fencedBlock("chorus-verdict", REJECT) : undefined;
  };
};

describe("a team run on a disk that is full for a while", () => {
  it.each<FullDiskRun & { turns: Agent[] }>([
    { at: "plan", turns: ["plan", "worker", "reviewer", "summary"] },
    { at: "worker", turns: ["plan", "worker", "reviewer", "summary"] },
    { at: "reviewer", turns: ["plan", "worker", "reviewer", "summary"] },
    { at: "merge", turns: ["plan", "worker", "reviewer", "summary"] },
    { at: "summary", turns: ["plan", "worker", "reviewer", "summary"] },
    {
      at: "fix",
      answer: rejectOnce(),
      turns: ["plan", "worker", "reviewer", "fix", "reviewer", "summary"],
    },
    {
      at: "judge",
      plan: { topology: "best_of_n" },
      answer: (agent, turn) => {
        if (agent !== "worker") return undefined;
        write(turn, "alpha.txt", `${turn.thread.id}\n`);
        return result();
      },
      turns: ["plan", "worker", "worker", "judge", "reviewer", "summary"],
    },
    {
      at: "worker",
      plan: {
        topology: "pipeline",
        stages: ["one", "two"].map((id) => ({
          id,
          title: id,
          brief: "b",
          kind: "implement",
          difficulty: "easy",
        })),
      },
      turns: ["plan", "worker", "worker", "reviewer", "summary"],
    },
  ])("goes on by itself, with nothing done twice ($at, $plan.topology)", async (scripted) => {
    const run = await startOnSmallDisk(scripted);

    await run.diskHasRoom();
    const done = await run.until("awaiting_final_approval");

    expect(run.agentTurns).toEqual(scripted.turns);
    expect(run.task()).toMatchObject({ status: "merged", escalation: null });
    expect(done).toMatchObject({ failure: null, summary: "Done." });
  });

  it("hands a task to its owner afterwards when its agent failed meanwhile", async () => {
    let fails = true;
    const run = await startOnSmallDisk({
      at: "worker",
      answer: (agent) => (agent === "worker" && fails ? failed("boom") : undefined),
    });
    await run.diskHasRoom();
    expect((await run.escalated()).escalation).toContain("boom");

    fails = false;
    await run.service.retryTask({ runId: run.run.id, taskId: run.task()!.id });
    await run.until("awaiting_final_approval");
  });

  it("asks for the reviewer again afterwards when that one failed meanwhile", async () => {
    let fails = true;
    const run = await startOnSmallDisk({
      at: "reviewer",
      answer: (agent) => (agent === "reviewer" && fails ? failed("boom") : undefined),
    });
    await run.diskHasRoom();
    expect((await run.escalated()).reviewGap).toBe(true);

    fails = false;
    await run.service.retryTask({ runId: run.run.id, taskId: run.task()!.id });
    await run.until("awaiting_final_approval");
    expect(run.agentTurns.filter((agent) => agent === "worker")).toHaveLength(1);
  });

  it("fails afterwards, and can be resumed, when its conductor failed meanwhile", async () => {
    let fails = true;
    const run = await startOnSmallDisk({
      at: "plan",
      answer: (agent) => (agent === "plan" && fails ? failed("boom") : undefined),
    });
    await run.diskHasRoom();
    expect((await run.until("failed")).failure?.message).toContain("boom");

    fails = false;
    await run.service.resume({ runId: run.run.id });
    await run.until("awaiting_final_approval");
  });

  it("can be cancelled while it still waits for room", async () => {
    const run = await startOnSmallDisk({ at: "reviewer" });
    const cancelled = run.diskHasRoom().then(() => run.service.cancel({ runId: run.run.id }));

    await cancelled;
    await run.until("cancelled");
    await new Promise((resolve) => setTimeout(resolve, 2_500));

    expect(run.task()?.status).toBe("cancelled");
    expect(run.agentTurns).toEqual(["plan", "worker", "reviewer"]);
  });

  it("ends as cancelled when its owner cancels it before there is room", async () => {
    const run = await startOnSmallDisk({ at: "reviewer" });
    await run.isFull;
    const cancelled = run.service.cancel({ runId: run.run.id });

    await run.diskHasRoom();
    await cancelled;

    expect(run.harness.rig.store.getTeamRun(run.run.id)?.status).toBe("cancelled");
    expect(run.task()?.status).toBe("cancelled");
  });

  it("plans again after feedback whose message could not be posted", async () => {
    const run = await startOnSmallDisk({ at: "none" });
    await run.until("awaiting_final_approval");
    const { hub, store } = run.harness.rig;
    const unsubscribe = hub.subscribe(`team:${run.run.id}`, null, {
      send: () => {
        if (store.getTeamRun(run.run.id)?.status === "planning") run.disk.fill();
      },
    });

    await run.service.feedback({ runId: run.run.id, text: LONG });
    unsubscribe();
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    run.disk.makeRoom();
    await vi.waitFor(() => expect(run.agentTurns.slice(4)).toEqual(["plan", "summary"]), 30_000);

    const posted = store.listTeamMessages(run.run.id, { limit: 10 }).map(({ text }) => text);
    expect(posted).toContainEqual(expect.stringContaining("Final review feedback"));
  });

  it("goes on with a review that its owner could not skip", async () => {
    let isCutOff = false;
    const disk = onSmallDisk(() =>
      startQuotaRun({
        plan: { brief: LONG },
        options: { routing: routedTo([CLAUDE], { reviewers: [AGY] }) },
        reviewer: (_turn, limit) => {
          if (isCutOff) return undefined;
          isCutOff = true;
          return limit(2);
        },
      }),
    );
    const run = await disk.opened;
    const { id } = await run.waits();
    expect(run.task().status).toBe("in_review");

    disk.fill();
    const skipped = run.service().skipTask({ runId: run.run.id, taskId: id });
    await expect(skipped).rejects.toThrow("the disk is full");
    disk.makeRoom();
    run.pass(2.1);
    await run.settle();

    expect(run.task().status).toBe("merged");
  });

  it("leaves a task with the account its owner picks after a hand-over found no room", async () => {
    let start = (): void => undefined;
    const isReady = new Promise<void>((resolve) => (start = resolve));
    const accounts: string[] = [];
    const disk = onSmallDisk(() =>
      startQuotaRun({
        plan: { brief: LONG },
        options: { routing: routedTo([CLAUDE, CODEX]) },
        worker: async (turn, limit) => {
          await isReady;
          accounts.push(turn.thread.profileId);
          write(turn, "alpha.txt");
          return accounts.length === 1 ? limit(3) : result();
        },
      }),
    );
    const run = await disk.opened;
    const { git } = run.harness;
    const handedOver = new Promise<void>((resolve) => {
      const { listWorktrees } = git;
      git.listWorktrees = (...args) => {
        if (run.task().cutOffThreadId !== undefined) {
          git.listWorktrees = listWorktrees;
          disk.fill();
          resolve();
        }
        return listWorktrees(...args);
      };
    });
    start();
    await handedOver;
    await new Promise((resolve) => setTimeout(resolve, 2_500));

    disk.makeRoom();
    const { id } = run.task();
    await run.service().assign({ runId: run.run.id, taskId: id, assignee: AGY });
    const isOver = ({ status }: TeamTask) => status === "merged" || status === "escalated";
    const task = await run.harness.waitForTask(run.run.id, "alpha", isOver, WAIT_FOR_MS);

    expect(task).toMatchObject({ status: "merged", escalation: null });
    expect(accounts).toEqual(["claude-main", "agy-main"]);
  });

  it("hands over a rejected task that has no worker to fix it", async () => {
    const disk = onSmallDisk(() => createTeamHarness({ entries: agents(), script: () => "" }));
    const { service, rig, repo, project, waitForTask } = disk.opened;
    const run = aTeamRun({
      projectId: project.id,
      options: defaultTeamOptions({ reviewersPerTask: 1 }),
      baseRef: repo.git("rev-parse", "HEAD").trim(),
      integrationBranch: "chorus/team/one",
    });
    const verdict = {
      ...{ id: "v1", taskId: "task-1", round: 1, threadId: "gone", at: run.createdAt },
      ...{ ...REJECT, reviewer: AGY, independent: true },
    };
    const { planned } = aTeamTask();
    const task = aTeamTask({
      planned: { ...planned, brief: LONG },
      status: "reviewed",
      assignee: CLAUDE,
      reviewRound: 1,
      verdicts: [verdict as ReviewVerdict],
    });
    rig.unitOfWork.run((tx) => {
      tx.putTeamRun(run);
      tx.putTeamTask(task);
    });

    disk.fill();
    service.recoverOnStartup();
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    disk.makeRoom();

    const { escalation } = await waitForTask(run.id, task.id, (t) => t.status === "escalated");
    expect(escalation).toContain("missing worker thread");
  });
});
