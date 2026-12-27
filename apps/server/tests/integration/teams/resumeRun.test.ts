import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";

import type { TeamOptions, TeamTask } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { TeamTurnOutcome } from "@/domain/threads/threadPorts.js";
import { aTeamTask } from "@tests/support/entities.js";
import { removeTempDirs, repoAt } from "@tests/support/gitRepo.js";

import { ALPHA, failed, folderOf, PASS, readIfThere, result, write } from "./retryRig.js";
import {
  cleanupTeamHarnesses,
  createTeamHarness,
  defaultTeamOptions,
  fencedBlock,
  type RecordedTurn,
  type TeamTestHarness,
} from "./teamHarness.js";

const WAIT = 150_000;
const LIMIT = "You've hit your usage limit. Resets at 6pm.";
vi.setConfig({ testTimeout: 300_000, hookTimeout: 60_000 });

afterEach(async () => {
  await cleanupTeamHarnesses();
  removeTempDirs();
});

type Reply = string | TeamTurnOutcome | Promise<TeamTurnOutcome>;

const planned = (id: string, dependsOn: string[] = []) => ({
  ...ALPHA,
  id,
  title: id,
  brief: `Write ${id}.txt`,
  area: [`${id}.txt`],
  acceptance: [`${id}.txt exists`],
  dependsOn,
});
const verdict = fencedBlock("chorus-verdict", PASS);
/** Asks for alpha again, so that its task is pending although its work is merged. */
const CHANGED_ALPHA = fencedBlock("chorus-plan", {
  summary: "Another plan",
  risks: [],
  tasks: [{ ...planned("alpha"), brief: "Write alpha.txt with a title" }],
});

function writeOwnFile(turn: RecordedTurn): string {
  const id = turn.thread.team!.taskId!;
  write(turn, `${id}.txt`, `${id}\n`);
  return result();
}

interface Roles {
  tasks?: ReturnType<typeof planned>[];
  /** Answers instead of the plan; null lets the plan through. */
  conductor?: (call: number) => string | TeamTurnOutcome | null;
  worker?: (turn: RecordedTurn) => Reply;
  reviewer?: (turn: RecordedTurn) => Reply;
  options?: Partial<TeamOptions>;
}

async function start({ tasks = [planned("alpha")], options, ...roles }: Roles) {
  let plans = 0;
  const harness = createTeamHarness({
    script: (turn) => {
      const role = turn.thread.team?.role;
      if (role === "conductor") {
        if (turn.prompt.includes("Write the summary")) return "All of it is done.";
        plans += 1;
        const plan = { summary: "The plan", risks: [], tasks };
        return roles.conductor?.(plans) ?? fencedBlock("chorus-plan", plan);
      }
      if (role === "reviewer") return roles.reviewer?.(turn) ?? verdict;
      return roles.worker?.(turn) ?? writeOwnFile(turn);
    },
  });
  const run = await harness.service.create({
    projectId: harness.project.id,
    goal: "Ship it",
    options: defaultTeamOptions({ requirePlanApproval: false, reviewersPerTask: 0, ...options }),
  });
  const { store } = harness.rig;
  return {
    harness,
    run,
    service: harness.service,
    now: () => store.getTeamRun(run.id)!,
    task: (id: string): TeamTask => store.listTeamTasks(run.id).find((task) => task.id === id)!,
    reaches: (status: string) => harness.waitForRun(run.id, (r) => r.status === status, WAIT),
    taskIs: (id: string, status: string) =>
      harness.waitForTask(run.id, id, (task) => task.status === status, WAIT),
    turnsOf: (role: string) => harness.turns.filter((turn) => turn.thread.team?.role === role),
    files: () =>
      harness.repo.git("ls-tree", "--name-only", store.getTeamRun(run.id)!.integrationBranch!),
  };
}

/** Lets `git worktree list` fail `times` times once `when` holds. */
function failListing(harness: TeamTestHarness, times: number, when: () => boolean): void {
  const list = harness.git.listWorktrees;
  let left = times;
  harness.git.listWorktrees = async (cwd) => {
    if (left > 0 && when()) {
      left -= 1;
      throw new Error("git worktree list timed out");
    }
    return list(cwd);
  };
}

/** A turn that is still going on; it ends when the test is over. */
function busyTurn(onStart: () => void): Promise<TeamTurnOutcome> {
  onStart();
  return new Promise((resolve) => onTestEnd.push(() => resolve(failed("interrupted"))));
}
const onTestEnd: Array<() => void> = [];
afterEach(() => onTestEnd.splice(0).forEach((end) => end()));

describe("planning that fails after the owner's feedback", () => {
  it("goes back to the final gate, where the merged work can still be finished", async () => {
    const rig = await start({ conductor: (call) => (call === 1 ? null : failed(LIMIT)) });
    await rig.reaches("awaiting_final_approval");

    await rig.service.feedback({ runId: rig.run.id, text: "Also rename the title" });
    const after = await rig.harness.waitForRun(rig.run.id, (r) => r.status !== "planning", WAIT);

    expect(after.status).toBe("awaiting_final_approval");
    expect(after.failure?.message).toContain(LIMIT);
    expect(after.feedback).toEqual(["Also rename the title"]);
    expect(after.summary).toBe("All of it is done.");
    await rig.service.finish({ runId: rig.run.id, action: "merge" });
    expect(readIfThere(rig.harness.repo.dir, "alpha.txt")).toBe("alpha\n");
    expect(rig.now()).toMatchObject({ status: "completed", failure: null });
  });

  it("goes back there too when the owner turned down a plan that changed the merged task", async () => {
    const rig = await start({
      conductor: (call) => (call === 2 ? CHANGED_ALPHA : call === 3 ? failed(LIMIT) : null),
      options: { requirePlanApproval: true },
    });
    await rig.reaches("awaiting_plan_approval");
    await rig.service.approvePlan({ runId: rig.run.id });
    await rig.reaches("awaiting_final_approval");
    await rig.service.feedback({ runId: rig.run.id, text: "A new title" });
    await rig.reaches("awaiting_plan_approval");
    expect(rig.task("alpha").status).toBe("pending");

    await rig.service.rejectPlan({ runId: rig.run.id, feedback: "Smaller steps" });
    const after = await rig.harness.waitForRun(rig.run.id, (r) => r.status !== "planning", WAIT);

    expect(after.status).toBe("awaiting_final_approval");
    expect(after.failure?.message).toContain(LIMIT);
    await rig.service.finish({ runId: rig.run.id, action: "merge" });
    expect(readIfThere(rig.harness.repo.dir, "alpha.txt")).toBe("alpha\n");
  });
});

describe("a new plan of which nothing is merged", () => {
  it("still ends at the final gate when an earlier plan's work is merged", async () => {
    let works = true;
    const rig = await start({
      conductor: (call) => (call === 2 ? CHANGED_ALPHA : null),
      worker: (turn) => (works ? writeOwnFile(turn) : failed("boom")),
    });
    await rig.reaches("awaiting_final_approval");
    works = false;
    await rig.service.feedback({ runId: rig.run.id, text: "A new title" });
    await rig.taskIs("alpha", "escalated");

    await rig.service.skipTask({ runId: rig.run.id, taskId: "alpha" });
    const after = await rig.harness.waitForRun(
      rig.run.id,
      (r) => ["failed", "awaiting_final_approval"].includes(r.status),
      WAIT,
    );

    expect(after).toMatchObject({ status: "awaiting_final_approval", failure: null });
    await rig.service.finish({ runId: rig.run.id, action: "merge" });
    expect(readIfThere(rig.harness.repo.dir, "alpha.txt")).toBe("alpha\n");
  });
});

describe("resuming a failed run", () => {
  it("plans again when it never got a plan", async () => {
    const rig = await start({ conductor: (call) => (call === 1 ? failed(LIMIT) : null) });
    await rig.reaches("failed");

    await rig.service.resume({ runId: rig.run.id });

    expect(rig.now()).toMatchObject({ status: "planning", failure: null });
    await rig.reaches("awaiting_final_approval");
    expect(rig.files()).toContain("alpha.txt");
  });

  it("asks for a new plan, not for work, when the owner had rejected the last one", async () => {
    const rig = await start({
      conductor: (call) => (call === 2 ? failed(LIMIT) : null),
      options: { requirePlanApproval: true },
    });
    await rig.reaches("awaiting_plan_approval");
    await rig.service.rejectPlan({ runId: rig.run.id, feedback: "Smaller steps" });
    await rig.reaches("failed");

    await rig.service.resume({ runId: rig.run.id });
    await rig.reaches("awaiting_plan_approval");

    expect(rig.turnsOf("conductor").at(-1)?.prompt).toContain("Smaller steps");
    expect(rig.turnsOf("worker")).toHaveLength(0);
  });

  it("asks for a new plan when the last one has nothing left to do", async () => {
    let calls = 0;
    const rig = await start({
      worker: (turn) => ((calls += 1) === 1 ? failed("boom") : writeOwnFile(turn)),
    });
    await rig.taskIs("alpha", "escalated");
    await rig.service.skipTask({ runId: rig.run.id, taskId: "alpha" });
    await rig.reaches("failed");

    await rig.service.resume({ runId: rig.run.id });
    await rig.reaches("awaiting_final_approval");

    expect(rig.files()).toContain("alpha.txt");
  });

  it("goes on with what was merged, in review and half written", async () => {
    let allBusy = 0;
    let boom = true;
    let review = true;
    let writing = true;
    const rig = await start({
      tasks: [
        planned("base"),
        planned("broken", ["base"]),
        planned("writing", ["base"]),
        planned("reviewed", ["base"]),
      ],
      options: { reviewersPerTask: 1 },
      worker: (turn) => {
        const id = turn.thread.team!.taskId!;
        if (id === "broken" && boom) return failed("boom");
        if (id !== "writing" || !writing) return writeOwnFile(turn);
        write(turn, "half.txt", "half\n");
        return busyTurn(() => (allBusy += 1));
      },
      reviewer: (turn) => {
        if (turn.thread.team!.taskId !== "reviewed" || !review) return verdict;
        return busyTurn(() => (allBusy += 1));
      },
    });
    await rig.taskIs("broken", "escalated");
    await vi.waitFor(() => expect(allBusy).toBe(2), { timeout: WAIT, interval: 50 });
    const folder = folderOf(
      rig.turnsOf("worker").find((t) => t.thread.team?.taskId === "writing")!,
    );
    const mergedBase = rig.harness.repo.git("rev-parse", rig.run.integrationBranch!);
    failListing(rig.harness, 2, () => rig.task("broken").status === "ready");
    [boom, review, writing] = [false, false, false];

    await rig.service.retryTask({ runId: rig.run.id, taskId: "broken" });
    expect((await rig.reaches("failed")).failure?.message).toContain("git worktree list timed out");
    onTestEnd.splice(0).forEach((end) => end());
    await rig.service.resume({ runId: rig.run.id });
    await rig.reaches("awaiting_final_approval");

    expect(rig.files().split("\n")).toEqual(
      expect.arrayContaining(["base.txt", "broken.txt", "half.txt", "reviewed.txt", "writing.txt"]),
    );
    const { git } = rig.harness;
    const { integrationBranch } = rig.now();
    await expect(
      git.isAncestor(rig.harness.repo.dir, mergedBase, integrationBranch!),
    ).resolves.toBe(true);
    expect(rig.turnsOf("worker").filter((t) => t.thread.team?.taskId === "reviewed")).toHaveLength(
      1,
    );
    expect(folder).not.toBe("");
  });

  it("is refused while a task of the run cannot be read", async () => {
    const rig = await start({ worker: () => failed("boom"), conductor: () => failed("no plan") });
    await rig.reaches("failed");
    const newer = { ...aTeamTask({ id: "newer", runId: rig.run.id }), status: "from-2028" };
    rig.harness.rig.store.transaction((tx) => tx.putTeamTask(newer as unknown as TeamTask));

    await expect(rig.service.resume({ runId: rig.run.id })).rejects.toThrow(/newer/);

    expect(rig.now().status).toBe("failed");
  });

  it("is refused for a run that has not failed", async () => {
    const rig = await start({});
    await rig.reaches("awaiting_final_approval");

    await expect(rig.service.resume({ runId: rig.run.id })).rejects.toThrow("has not failed");
  });
});

describe("a git step that fails while the scheduler is readied", () => {
  /** One task is escalated, the other one's worker is busy and has written a file. */
  async function oneBusy() {
    let busy = "";
    const rig = await start({
      tasks: [planned("one"), planned("two")],
      worker: (turn) => {
        if (turn.thread.team!.taskId === "one" && turn.turnIndex === 1) {
          if (rig0.failOne) return failed("boom");
          return writeOwnFile(turn);
        }
        writeOwnFile(turn);
        return busyTurn(() => (busy = folderOf(turn)));
      },
    });
    await rig.taskIs("one", "escalated");
    await vi.waitFor(() => expect(busy).not.toBe(""), { timeout: WAIT, interval: 50 });
    rig0.failOne = false;
    return { ...rig, busy };
  }
  const rig0 = { failOne: true };

  it("is tried again, so one hiccup does not end the run", async () => {
    rig0.failOne = true;
    const rig = await oneBusy();
    failListing(rig.harness, 1, () => rig.task("one").status === "ready");

    await rig.service.retryTask({ runId: rig.run.id, taskId: "one" });
    await rig.taskIs("one", "merged");

    expect(rig.now().status).toBe("running");
    expect(readIfThere(rig.busy, "two.txt")).toBe("two\n");
  });

  it("leaves another worker's unsaved files where they are when it ends the run", async () => {
    rig0.failOne = true;
    const rig = await oneBusy();
    failListing(rig.harness, 2, () => rig.task("one").status === "ready");

    await rig.service.retryTask({ runId: rig.run.id, taskId: "one" });
    await rig.reaches("failed");
    onTestEnd.splice(0).forEach((end) => end());
    await rig.harness.service.shutdown();

    expect(readIfThere(rig.busy, "two.txt")).toBe("two\n");
    const messages = rig.harness.rig.store.listTeamMessages(rig.run.id, { limit: 100 });
    expect(messages.map(({ text }) => text).join("\n")).toContain(rig.busy);
  });
});

describe("a run whose integration folder is gone", () => {
  it("is finished from its branch", async () => {
    const rig = await start({});
    await rig.reaches("awaiting_final_approval");
    const folder = join(rig.harness.worktreesDir, `team-${rig.run.id}`, "integration");
    const tip = repoAt(folder).git("rev-parse", "HEAD");
    rmSync(folder, { recursive: true, force: true });

    const kept = await rig.service.finish({ runId: rig.run.id, action: "keep_branch" });

    expect(kept.commit).toBe(tip);
    expect(existsSync(folder)).toBe(false);
  });
});
