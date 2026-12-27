import { writeFileSync } from "node:fs";
import { join } from "node:path";

import type { PlannedTask } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { CheckCommandRunner } from "@/domain/teams/teamPorts.js";
import { removeTempDirs } from "@tests/support/gitRepo.js";

import { ALPHA, WAIT_MS } from "./retryRig.js";
import {
  cleanupTeamHarnesses,
  createTeamHarness,
  defaultTeamOptions,
  fencedBlock,
  type RecordedTurn,
} from "./teamHarness.js";

vi.setConfig({ testTimeout: 200_000 });

let release = (): void => undefined;

afterEach(async () => {
  release();
  await cleanupTeamHarnesses();
  removeTempDirs();
});

const ONE = { ...ALPHA, id: "one", title: "One", area: ["shared"] } as PlannedTask;
const TWO = { ...ALPHA, id: "two", title: "Two", area: ["shared"] } as PlannedTask;

/** A run without reviewers whose first check in the integration folder waits to be let go. */
async function startHeldCheck(tasks: PlannedTask[]) {
  const held = new Promise<void>((resolve) => (release = resolve));
  const integrationRuns: string[] = [];
  const checkRunner: CheckCommandRunner = {
    run: async (cwd, command) => {
      if (cwd.endsWith("integration")) {
        integrationRuns.push(cwd);
        if (integrationRuns.length === 1) await held;
      }
      return { command, passed: true, exitCode: 0, tail: "ok" };
    },
  };
  const basesOf = new Map<string, string>();
  const harness = createTeamHarness({
    checkCommand: "pnpm test",
    checkRunner,
    script: (turn: RecordedTurn) => {
      if (turn.thread.team?.role === "conductor") {
        if (turn.prompt.includes("Write the summary")) return "Done.";
        return fencedBlock("chorus-plan", { summary: "Plan", risks: [], tasks });
      }
      const id = turn.thread.team?.taskId ?? "";
      const { path, baseRef } = turn.thread.worktree!;
      basesOf.set(id, baseRef);
      writeFileSync(join(path, `${id}.txt`), "done\n");
      return fencedBlock("chorus-result", {
        summary: `Wrote ${id}`,
        filesChanged: [`${id}.txt`],
        checks: [],
        openQuestions: [],
      });
    },
  });
  const run = await harness.service.create({
    projectId: harness.project.id,
    goal: "Ship it",
    options: defaultTeamOptions({ reviewersPerTask: 0, requirePlanApproval: false }),
  });
  const filesAt = (ref: string) =>
    harness.repo.git("ls-tree", "-r", "--name-only", ref).split("\n");
  return { harness, run, integrationRuns, basesOf, filesAt };
}

describe("a merge that is still being checked", () => {
  it("lets a dependant start on the merged work, and the run end only after the check", async () => {
    const rig = await startHeldCheck([ONE, { ...TWO, area: ["other"], dependsOn: ["one"] }]);
    const { harness, run, integrationRuns } = rig;

    // The second task reaches its merge, which has to wait for the first one's check.
    const second = await harness.waitForTask(run.id, "two", (t) => t.status === "passed", WAIT_MS);

    expect(rig.filesAt(rig.basesOf.get("two")!)).toContain("one.txt");
    expect(second.status).toBe("passed");
    expect(integrationRuns).toHaveLength(1);
    expect(harness.rig.store.listTeamTasks(run.id)[0]!.status).toBe("merged");

    release();
    const done = await harness.waitForRun(
      run.id,
      (r) => r.status === "awaiting_final_approval",
      WAIT_MS,
    );
    expect(rig.filesAt(done.integrationBranch!)).toEqual(
      expect.arrayContaining(["one.txt", "two.txt"]),
    );
  });

  it("does not start the final check while the last merge is being checked", async () => {
    const { harness, run, integrationRuns } = await startHeldCheck([ONE]);
    await harness.waitForTask(run.id, "one", (t) => t.status === "merged", WAIT_MS);

    harness.service.notifyQuotaUpdated();
    expect(harness.rig.store.getTeamRun(run.id)!.status).toBe("running");

    release();
    await harness.waitForRun(run.id, (r) => r.status === "awaiting_final_approval", WAIT_MS);
    // The final check found the files the merge check had just seen.
    expect(integrationRuns).toHaveLength(1);
  });

  it("starts a second task on the same files only once the first one's merge is in", async () => {
    const rig = await startHeldCheck([ONE, TWO]);
    release();
    await rig.harness.waitForRun(
      rig.run.id,
      (r) => r.status === "awaiting_final_approval",
      WAIT_MS,
    );
    expect(rig.filesAt(rig.basesOf.get("two")!)).toContain("one.txt");
  });
});
