import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { createCheckCommandRunner } from "@/infrastructure/process/checkCommandRunner.js";
import { aTeamRun, aTeamTask } from "@tests/support/entities.js";
import { removeTempDirs } from "@tests/support/gitRepo.js";

import {
  CLAUDE_REF,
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

describe("Team engine: merge conflict resolver, integration fixer, and crash recovery", () => {
  it("spawns a resolver agent when parallel branches conflict on merge and completes cleanly", async () => {
    let resolverSpawned = false;
    const harness = createTeamHarness({
      script: (turn) => {
        const role = turn.thread.team?.role;
        const taskId = turn.thread.team?.taskId;
        if (role === "conductor") {
          if (turn.prompt.includes("Write the summary")) return "## Summary\nConflict resolved.";
          return fencedBlock("chorus-plan", {
            summary: "Two tasks that end up touching the same file",
            tasks: [
              {
                id: "one",
                title: "Task one",
                brief: "Edit shared.txt",
                dependsOn: [],
                area: ["one"],
                kind: "implement",
                difficulty: "easy",
                topology: "solo",
                acceptance: ["shared.txt updated"],
              },
              {
                id: "two",
                title: "Task two",
                brief: "Also edit shared.txt",
                dependsOn: [],
                area: ["two"],
                kind: "implement",
                difficulty: "easy",
                topology: "solo",
                acceptance: ["shared.txt updated"],
              },
            ],
            risks: [],
          });
        }
        if (role === "worker") {
          writeFileSync(join(turn.thread.worktree!.path, "shared.txt"), `edit from ${taskId}\n`);
          return fencedBlock("chorus-result", {
            summary: `Edited shared.txt for ${taskId}`,
            filesChanged: ["shared.txt"],
            checks: [],
            openQuestions: [],
          });
        }
        if (role === "resolver") {
          resolverSpawned = true;
          expect(turn.prompt).toContain("shared.txt");
          writeFileSync(
            join(turn.thread.worktree!.path, "shared.txt"),
            "edit from one\nedit from two\n",
          );
          return "Resolved conflict in shared.txt by preserving both changes.";
        }
        throw new Error(`Unexpected role: ${role}`);
      },
    });

    harness.repo.write("shared.txt", "initial\n");
    harness.repo.commit("add shared.txt");

    const created = await harness.service.create({
      projectId: harness.project.id,
      goal: "Resolve parallel conflict",
      options: defaultTeamOptions({
        reviewersPerTask: 0,
        requirePlanApproval: false,
        requireFinalApproval: true,
      }),
    });

    await harness.waitForRun(created.id, (r) => r.status === "awaiting_final_approval");
    expect(resolverSpawned).toBe(true);

    await harness.service.finish({ runId: created.id, action: "merge" });
    expect(harness.repo.read("shared.txt")).toBe("edit from one\nedit from two\n");
    await harness.service.shutdown();
  });

  it("spawns a fixer agent when the real integration check command fails and succeeds after re-check", async () => {
    const checkCommand = `${JSON.stringify(process.execPath)} -e "const fs=require('fs'); if (!fs.existsSync('fixed.ok')) { console.error('missing fixed.ok'); process.exit(1); } console.log('verified');"`;
    let fixerRuns = 0;

    const harness = createTeamHarness({
      checkCommand,
      checkRunner: createCheckCommandRunner({ env: { ...process.env } }),
      script: (turn) => {
        const role = turn.thread.team?.role;
        if (role === "conductor") {
          if (turn.prompt.includes("Write the summary")) {
            expect(turn.prompt).toContain("passed");
            return "## Summary\nFixed during integration.";
          }
          return fencedBlock("chorus-plan", {
            summary: "Feature needing integration fix",
            tasks: [
              {
                id: "feat",
                title: "Add feature",
                brief: "Write feat.txt",
                dependsOn: [],
                area: ["feat.txt"],
                kind: "implement",
                difficulty: "easy",
                topology: "solo",
                acceptance: ["feat.txt exists"],
              },
            ],
            risks: [],
          });
        }
        if (role === "worker") {
          writeFileSync(join(turn.thread.worktree!.path, "feat.txt"), "feature\n");
          return fencedBlock("chorus-result", {
            summary: "Added feat.txt",
            filesChanged: ["feat.txt"],
            checks: [],
            openQuestions: [],
          });
        }
        if (role === "fixer") {
          fixerRuns += 1;
          expect(turn.prompt).toContain("missing fixed.ok");
          writeFileSync(join(turn.thread.worktree!.path, "fixed.ok"), "true\n");
          return "Added missing fixed.ok";
        }
        throw new Error(`Unexpected role: ${role}`);
      },
    });

    const created = await harness.service.create({
      projectId: harness.project.id,
      goal: "Integration fixer recovery",
      options: defaultTeamOptions({
        reviewersPerTask: 0,
        requirePlanApproval: false,
        requireFinalApproval: true,
      }),
    });

    await harness.waitForRun(created.id, (r) => r.status === "awaiting_final_approval");
    expect(fixerRuns).toBe(1);

    await harness.service.finish({ runId: created.id, action: "merge" });
    expect(harness.repo.read("feat.txt")).toBe("feature\n");
    expect(harness.repo.read("fixed.ok")).toBe("true\n");
    await harness.service.shutdown();
  });

  it("resumes an in-progress run after restart via recoverOnStartup()", async () => {
    const harness = createTeamHarness({
      script: () => {
        throw new Error("initial service should not execute before crash");
      },
    });
    const baseRef = harness.repo.git("rev-parse", "HEAD");
    const runId = "run-crashed";
    const integrationBranch = "chorus/team/recover-1";

    // Seed a branch for task-2 that was mid-merge when the server crashed
    const passedWt = join(harness.worktreesDir, "pre-task-2");
    await harness.git.createWorktree(harness.repo.dir, {
      path: passedWt,
      branch: "chorus/task/task-2-pre",
      baseRef,
    });
    writeFileSync(join(passedWt, "task2.txt"), "from before crash\n");
    await harness.git.commitAll(passedWt, "task-2 done before crash");

    const plan = {
      summary: "Recover interrupted tasks",
      tasks: [
        {
          id: "task-1",
          title: "Interrupted worker",
          brief: "Write task1.txt",
          dependsOn: [],
          area: ["task1.txt"],
          kind: "implement" as const,
          difficulty: "easy" as const,
          topology: "solo" as const,
          acceptance: ["task1.txt exists"],
        },
        {
          id: "task-2",
          title: "Interrupted merge",
          brief: "Already built task2.txt",
          dependsOn: [],
          area: ["task2.txt"],
          kind: "implement" as const,
          difficulty: "easy" as const,
          topology: "solo" as const,
          acceptance: ["task2.txt exists"],
        },
      ],
      risks: [],
    };

    harness.rig.unitOfWork.run((tx) => {
      tx.putTeamRun(
        aTeamRun({
          id: runId,
          projectId: harness.project.id,
          goal: "Recover after crash",
          status: "running",
          options: defaultTeamOptions({
            reviewersPerTask: 0,
            requirePlanApproval: false,
            requireFinalApproval: true,
          }),
          plan,
          baseRef,
          baseBranch: "main",
          integrationBranch,
        }),
      );
      tx.putTeamTask(
        aTeamTask({
          runId,
          id: "task-1",
          planned: plan.tasks[0]!,
          status: "running", // crashed mid-turn on attempt 1 -> should retry once!
          assignee: CLAUDE_REF,
          attempts: 1,
        }),
      );
      tx.putTeamTask(
        aTeamTask({
          runId,
          id: "task-2",
          planned: plan.tasks[1]!,
          status: "merging", // crashed mid-merge -> should reset to passed and merge!
          assignee: CLAUDE_REF,
          branch: "chorus/task/task-2-pre",
          attempts: 1,
          result: {
            summary: "task-2 ready",
            filesChanged: ["task2.txt"],
            checks: [],
            openQuestions: [],
          },
        }),
      );
    });

    // Boot a brand-new TeamService instance on the same SQLite DB and call recoverOnStartup()
    const recoveredService = harness.rebuildService((turn) => {
      const role = turn.thread.team?.role;
      if (role === "worker") {
        writeFileSync(join(turn.thread.worktree!.path, "task1.txt"), "recovered task1\n");
        return fencedBlock("chorus-result", {
          summary: "Recovered task-1",
          filesChanged: ["task1.txt"],
          checks: [],
          openQuestions: [],
        });
      }
      if (role === "conductor") {
        return "## Summary\nRecovered and completed both tasks.";
      }
      throw new Error(`Unexpected role: ${role}`);
    });

    recoveredService.recoverOnStartup();

    const awaitingFinal = await harness.waitForRun(
      runId,
      (r) => r.status === "awaiting_final_approval",
    );
    expect(awaitingFinal.summary).toContain("Recovered and completed");
    expect(harness.rig.store.listTeamTasks(runId).every((t) => t.status === "merged")).toBe(true);

    await recoveredService.finish({ runId, action: "merge" });
    expect(harness.repo.read("task1.txt")).toBe("recovered task1\n");
    expect(harness.repo.read("task2.txt")).toBe("from before crash\n");

    await recoveredService.shutdown();
  });
});
