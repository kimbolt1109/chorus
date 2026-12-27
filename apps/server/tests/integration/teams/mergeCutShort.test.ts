import type { Failure, TeamTask } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { removeTempDirs } from "@tests/support/gitRepo.js";

import { AGY, CLAUDE, CODEX, routedTo } from "./quotaRig.js";
import {
  agents,
  ALPHA,
  folderOf,
  PASS,
  readIfThere,
  result,
  WAIT_MS,
  write,
  type Reply,
} from "./retryRig.js";
import {
  cleanupTeamHarnesses,
  createTeamHarness,
  defaultTeamOptions,
  fencedBlock,
  type RecordedTurn,
  type TeamTestHarness,
} from "./teamHarness.js";

vi.setConfig({ testTimeout: 240_000, hookTimeout: 60_000 });

afterEach(async () => {
  await cleanupTeamHarnesses();
  removeTempDirs();
});

const LIMIT: Failure = {
  class: "usage_limit",
  message: "You have reached your limit",
  retryable: false,
};
const OVERLOADED: Failure = {
  class: "provider_error",
  message: "overloaded",
  retryable: true,
  outage: true,
};
const CRASHED: Failure = {
  class: "transport_error",
  message: "CLI exited (code 1)",
  retryable: true,
};

function ended(failure: Failure): Reply {
  return { runId: "tr-cut", status: "failed", finalText: "", failure, tokens: null };
}

/**
 * Two tasks that wrote the same file from the same commit, each passed by a reviewer. The second one
 * to merge needs the scripted resolver, whose work is cut short.
 */
async function startConflict(
  resolver: (turn: RecordedTurn, call: number) => Reply,
  prepare?: (harness: TeamTestHarness) => void,
) {
  let resolvers = 0;
  const workers: string[] = [];
  let bothStarted = (): void => undefined;
  const started = new Promise<void>((resolve) => (bothStarted = resolve));
  const harness = createTeamHarness({
    entries: agents(),
    // The third wait of an outage lasts until the turn is taken away.
    sleep: (ms, signal) =>
      ms < 100_000
        ? Promise.resolve()
        : new Promise((resolve) => signal?.addEventListener("abort", () => resolve())),
    script: async (turn) => {
      const { role, taskId } = turn.thread.team!;
      if (role === "conductor") {
        if (turn.prompt.includes("Write the summary")) return "Done.";
        const tasks = ["one", "two"].map((id) => ({
          ...ALPHA,
          id,
          title: id,
          area: [`${id}.txt`],
        }));
        return fencedBlock("chorus-plan", { summary: "Two", risks: [], tasks });
      }
      if (role === "reviewer") return fencedBlock("chorus-verdict", PASS);
      if (role === "resolver") return resolver(turn, (resolvers += 1));
      workers.push(taskId!);
      if (workers.length === 2) bothStarted();
      await started;
      write(turn, "shared.txt", `${taskId} version\n`);
      write(turn, `${taskId}.txt`, `${readIfThere(folderOf(turn), `${taskId}.txt`) ?? ""}more\n`);
      return result();
    },
  });
  prepare?.(harness);
  const { service } = harness;
  const run = await service.create({
    projectId: harness.project.id,
    goal: "Ship",
    options: defaultTeamOptions({
      requirePlanApproval: false,
      reviewersPerTask: 1,
      maxParallel: 2,
      routing: routedTo([CLAUDE, AGY], { reviewers: [CODEX] }),
    }),
  });
  const tasks = () => harness.rig.store.listTeamTasks(run.id);
  /** The task whose merge came second. */
  const second = (isThere: (task: TeamTask) => boolean) =>
    Promise.race(["one", "two"].map((id) => harness.waitForTask(run.id, id, isThere, WAIT_MS)));
  return {
    service,
    run,
    workers,
    second,
    task: (id: string) => tasks().find((task) => task.id === id)!,
    escalated: () => second((task) => task.status === "escalated"),
    resolvers: () =>
      harness.turns
        .filter(({ thread }) => thread.team?.role === "resolver")
        .map(({ thread }) => thread.profileId),
    retry: (taskId: string, note?: string) => service.retryTask({ runId: run.id, taskId, note }),
    settle: async () => {
      const done = await harness.waitForRun(
        run.id,
        ({ status }) => status === "awaiting_final_approval",
        WAIT_MS,
      );
      return (file: string) => harness.repo.git("show", `${done.integrationBranch}:${file}`);
    },
  };
}

const resolve = (turn: RecordedTurn): Reply => {
  write(turn, "shared.txt", "both versions\n");
  return "Resolved.";
};

describe("a retry of a task whose merge was cut short", () => {
  it("merges the reviewed work again after a usage limit, with a resolver of another account", async () => {
    const rig = await startConflict((turn, call) => (call === 1 ? ended(LIMIT) : resolve(turn)));
    const cut = await rig.escalated();
    expect(cut.escalation).toContain("You have reached your limit");
    expect(cut.escalation).toContain(cut.branch);

    await rig.retry(cut.id);
    const file = await rig.settle();

    expect(rig.workers).toHaveLength(2);
    expect(rig.task(cut.id)).toMatchObject({
      status: "merged",
      reviewRound: 1,
      branch: cut.branch,
      reviewedCommit: cut.reviewedCommit,
      verdicts: cut.verdicts,
      escalation: null,
    });
    expect(cut.verdicts).toHaveLength(1);
    expect(file("shared.txt")).toBe("both versions");
    const [first, next] = rig.resolvers();
    expect(next).not.toBe(first);
  });

  it("merges it again while its resolver still waits for a provider that does not answer", async () => {
    const rig = await startConflict((turn) =>
      turn.thread.profileId === "claude-main" ? ended(OVERLOADED) : resolve(turn),
    );
    const waiting = await rig.second((task) => task.outage !== undefined);
    expect(waiting.status).toBe("merging");

    await rig.retry(waiting.id);
    const file = await rig.settle();

    expect(rig.workers).toHaveLength(2);
    expect(rig.task(waiting.id)).toMatchObject({
      status: "merged",
      verdicts: waiting.verdicts,
      reviewedCommit: waiting.reviewedCommit,
    });
    expect(file("shared.txt")).toBe("both versions");
  });

  it("has the account that the owner picked resolve the conflict", async () => {
    const rig = await startConflict((turn) =>
      turn.thread.profileId === "claude-main" ? ended(CRASHED) : resolve(turn),
    );
    const waiting = await rig.second((task) => task.outage !== undefined);

    await rig.service.assign({ runId: rig.run.id, taskId: waiting.id, assignee: CODEX });
    await rig.retry(waiting.id);
    await rig.settle();

    expect(rig.workers).toHaveLength(2);
    expect(rig.resolvers().at(-1)).toBe(CODEX.profileId);
    expect(rig.task(waiting.id)).toMatchObject({ status: "merged", verdicts: waiting.verdicts });
  });

  it("merges it again when git failed", async () => {
    let merges = 0;
    const rig = await startConflict(resolve, ({ git }) => {
      const { merge } = git;
      git.merge = async (...args) => {
        merges += 1;
        if (merges === 1) throw new Error("index.lock exists");
        return merge(...args);
      };
    });
    const cut = await rig.escalated();
    expect(cut.escalation).toContain("index.lock exists. The finished work stays on");

    await rig.retry(cut.id);
    await rig.settle();

    expect(rig.workers).toHaveLength(2);
    expect(rig.task(cut.id)).toMatchObject({ status: "merged", verdicts: cut.verdicts });
  });

  it("has a worker go on from the finished work when the owner adds a note", async () => {
    const rig = await startConflict((turn, call) => (call === 1 ? ended(LIMIT) : resolve(turn)));
    const cut = await rig.escalated();

    await rig.retry(cut.id, "Say it twice");
    const file = await rig.settle();

    expect(rig.workers).toEqual([...rig.workers.slice(0, 2), cut.id]);
    expect(file(`${cut.id}.txt`)).toBe("more\nmore");
  });

  it("starts over when a resolver was done and the conflict is still there", async () => {
    const rig = await startConflict((turn, call) => (call === 1 ? "I give up." : resolve(turn)));
    const cut = await rig.escalated();

    await rig.retry(cut.id);
    const file = await rig.settle();

    expect(rig.workers).toEqual([...rig.workers.slice(0, 2), cut.id]);
    expect(file(`${cut.id}.txt`)).toBe("more");
  });
});
