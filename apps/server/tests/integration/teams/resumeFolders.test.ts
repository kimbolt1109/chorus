import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { ConflictError } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createTempDir, removeTempDirs, repoAt } from "@tests/support/gitRepo.js";
import { holdOpen } from "@tests/support/holdOpen.js";

import { ALPHA, failed, result, WAIT_MS, write } from "./retryRig.js";
import {
  cleanupTeamHarnesses,
  createTeamHarness,
  defaultTeamOptions,
  fencedBlock,
} from "./teamHarness.js";

vi.setConfig({ testTimeout: 300_000, hookTimeout: 60_000 });

afterEach(async () => {
  await cleanupTeamHarnesses();
  removeTempDirs();
});

/** A run whose last check failed with nobody to approve it: its task is merged and its folder gone. */
async function failedWithMergedWork(beforeFailing?: (folder: string) => Promise<void>) {
  let passes = false;
  const checkedIn: string[] = [];
  const harness = createTeamHarness({
    checkCommand: "npm test",
    checkRunner: {
      run: async (cwd, command) => {
        checkedIn.push(cwd);
        if (!passes) await beforeFailing?.(cwd);
        return { command, passed: passes, exitCode: passes ? 0 : 1, tail: "x" };
      },
    },
    script: (turn) => {
      const role = turn.thread.team?.role;
      if (role === "conductor") {
        if (turn.prompt.includes("Write the summary")) return "Done.";
        return fencedBlock("chorus-plan", { summary: "One", risks: [], tasks: [ALPHA] });
      }
      if (role === "fixer") return failed("no idea");
      write(turn, "alpha.txt");
      return result();
    },
  });
  const run = await harness.service.create({
    projectId: harness.project.id,
    goal: "Ship alpha",
    options: defaultTeamOptions({
      requirePlanApproval: false,
      requireFinalApproval: false,
      reviewersPerTask: 0,
    }),
  });
  await harness.waitForRun(run.id, (r) => r.status === "failed", WAIT_MS);
  const folder = join(harness.worktreesDir, `team-${run.id}`, "integration");
  await vi.waitFor(() => expect(harness.repo.git("worktree", "list")).not.toContain("team-"), {
    timeout: WAIT_MS,
    interval: 50,
  });
  passes = true;
  checkedIn.length = 0;
  return {
    harness,
    folder,
    checkedIn,
    branch: run.integrationBranch!,
    now: () => harness.rig.store.getTeamRun(run.id)!,
    resume: () => harness.service.resume({ runId: run.id }),
    ended: () =>
      harness.waitForRun(run.id, (r) => ["failed", "completed"].includes(r.status), WAIT_MS),
    finish: () => harness.service.finish({ runId: run.id, action: "merge" }),
  };
}

describe("resuming a run whose branch the owner has checked out", () => {
  it("is refused for a worktree of the owner's, which stays as it is", async () => {
    const run = await failedWithMergedWork();
    const { repo } = run.harness;
    const look = join(createTempDir("owner look "), "look");
    repo.git("worktree", "add", "--quiet", look, run.branch);
    writeFileSync(join(look, "my-notes.txt"), "the owner's own file\n");

    const refused = await run.resume().catch((error: unknown) => error);

    expect(refused).toBeInstanceOf(ConflictError);
    expect((refused as Error).message).toBe(
      `Branch "${run.branch}" is checked out in ${look}. Switch that folder to another branch, then try again.`,
    );
    expect(run.now()).toMatchObject({ status: "failed", failedWhile: "integrating" });

    repoAt(look).git("switch", "--quiet", "--detach");
    await run.resume();
    expect((await run.ended()).status).toBe("completed");
    await run.finish();

    expect(run.checkedIn).toEqual([run.folder]);
    expect(readFileSync(join(look, "my-notes.txt"), "utf8")).toBe("the owner's own file\n");
    expect(repo.read("alpha.txt")).toBe("alpha\n");
  });

  it("is refused for the project itself, where the owner's merge goes on", async () => {
    const run = await failedWithMergedWork();
    const { repo } = run.harness;
    repo.git("switch", "--quiet", "--create", "mine");
    repo.write("alpha.txt", "mine\n");
    repo.write("two.txt", "mine\n");
    repo.commit("mine");
    repo.git("switch", "--quiet", run.branch);
    repo.write("two.txt", "theirs\n");
    repo.commit("theirs");
    expect(() => repo.git("merge", "mine")).toThrow();
    repo.write("alpha.txt", "resolved by hand\n");
    repo.git("add", "alpha.txt");
    const merging = repo.git("rev-parse", "MERGE_HEAD");
    const status = repo.git("status", "--porcelain");

    await expect(run.resume()).rejects.toThrow(`is checked out in ${repo.dir}`);

    expect(run.now().status).toBe("failed");
    expect(repo.git("rev-parse", "MERGE_HEAD")).toBe(merging);
    expect(repo.git("status", "--porcelain")).toBe(status);
    expect(repo.read("alpha.txt")).toBe("resolved by hand\n");
  });

  it("is not touched when Uriel starts again either", async () => {
    const run = await failedWithMergedWork();
    const { repo, rig } = run.harness;
    repo.git("switch", "--quiet", "--create", "mine");
    repo.write("alpha.txt", "mine\n");
    repo.commit("mine");
    repo.git("switch", "--quiet", run.branch);
    repo.write("alpha.txt", "theirs\n");
    repo.commit("theirs");
    expect(() => repo.git("merge", "mine")).toThrow();
    const merging = repo.git("rev-parse", "MERGE_HEAD");
    // Uriel stopped between making the run go on and making its folder.
    rig.unitOfWork.run((tx) => tx.putTeamRun({ ...run.now(), status: "running", failure: null }));

    run.harness.rebuildService(() => failed("nobody is asked")).recoverOnStartup();
    const ended = await run.ended();

    expect(ended.failure?.message).toContain(`is checked out in ${repo.dir}`);
    expect(repo.git("rev-parse", "MERGE_HEAD")).toBe(merging);
    expect(repo.git("branch", "--show-current")).toBe(run.branch);
  });
});

describe("resuming a run whose folder could not be deleted completely", () => {
  it.runIf(process.platform === "win32")(
    "goes on in a folder beside what is left, and Finish clears both away",
    async () => {
      let release = async () => {};
      const run = await failedWithMergedWork(async (folder) => {
        repoAt(folder).write("node_modules/tool.lock", "in use\n");
        await release();
        release = await holdOpen(join(folder, "node_modules"), 200_000);
      });
      const { repo } = run.harness;
      try {
        await run.resume();
        expect((await run.ended()).failure).toBeNull();
        expect(existsSync(join(run.folder, "node_modules"))).toBe(true);
      } finally {
        await release();
      }

      const [checked] = run.checkedIn;
      expect(checked).not.toBe(run.folder);
      await run.finish();
      expect(repo.read("alpha.txt")).toBe("alpha\n");
      expect(existsSync(checked!)).toBe(false);
      await vi.waitFor(() => expect(existsSync(run.folder)).toBe(false), 20_000);
    },
  );
});
