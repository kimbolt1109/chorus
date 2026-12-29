import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { ValidationError } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AGENT_MEMORY_BYTES, MEMORY_RESERVE_BYTES } from "@/domain/teams/memoryCap.js";
import { removeTempDirs } from "@tests/support/gitRepo.js";

import {
  cleanupTeamHarnesses,
  CODEX_REF,
  createTeamHarness,
  defaultTeamOptions,
  fencedBlock,
} from "./teamHarness.js";

vi.setConfig({ testTimeout: 300_000, hookTimeout: 60_000 });

afterEach(async () => {
  await cleanupTeamHarnesses();
  removeTempDirs();
});

describe("Team engine: solo DAG lifecycle, gates, and plan repair", () => {
  it("settles an interrupted conductor turn instead of keeping the run in planning", async () => {
    const harness = createTeamHarness({
      script: () => ({
        runId: "interrupted-plan",
        status: "interrupted",
        finalText: "",
        failure: null,
        tokens: null,
      }),
    });
    const run = await harness.service.create({
      projectId: harness.project.id,
      goal: "An interrupted planning turn",
      options: defaultTeamOptions(),
    });
    const failed = await harness.waitForRun(run.id, ({ status }) => status === "failed");
    expect(failed.failure?.message).toContain("turn interrupted");
  });

  it("runs plan -> approval gate -> parallel workers -> review round 1 fail -> send_back -> round 2 pass -> dependency merge -> check -> summary -> final merge", async () => {
    const workerThreadByTask = new Map<string, string>();
    const fixRoundThreads: string[] = [];
    const revokeCallsAtFixTurn: string[][] = [];
    const revokeTokenSpy: {
      current: { mock: { calls: Array<readonly [string]> } } | undefined;
    } = { current: undefined };
    const reviewerProfilesByTask = new Map<string, string[]>();
    /** The tasks' files each check run found in its folder. */
    const checked: string[][] = [];

    const harness = createTeamHarness({
      checkCommand: "pnpm test",
      checkRunner: {
        run: async (cwd, command) => {
          const files = ["alpha.txt", "beta.txt", "combined.txt"];
          checked.push(files.filter((file) => existsSync(join(cwd, file))));
          return { command, passed: true, exitCode: 0, tail: "3 tests passed" };
        },
      },
      script: (turn) => {
        const role = turn.thread.team?.role;
        const taskId = turn.thread.team?.taskId;

        if (role === "conductor") {
          if (turn.prompt.includes("Write the summary the user reads")) {
            return "## What changed\nShipped alpha, beta, combined.\n\n## What was verified\npnpm test passed.\n\n## Open risks\nNone.";
          }
          return fencedBlock("chorus-plan", {
            summary: "Build alpha and beta in parallel, then combine them.",
            tasks: [
              {
                id: "alpha",
                title: "Build alpha",
                brief: "Write alpha.txt",
                dependsOn: [],
                area: ["alpha.txt"],
                kind: "implement",
                difficulty: "easy",
                topology: "solo",
                acceptance: ["alpha.txt exists with fixed content"],
              },
              {
                id: "beta",
                title: "Build beta",
                brief: "Write beta.txt",
                dependsOn: [],
                area: ["beta.txt"],
                kind: "implement",
                difficulty: "easy",
                topology: "solo",
                acceptance: ["beta.txt exists"],
              },
              {
                id: "combine",
                title: "Combine alpha and beta",
                brief: "Write combined.txt after alpha and beta merge",
                dependsOn: ["alpha", "beta"],
                area: ["combined.txt"],
                kind: "implement",
                difficulty: "medium",
                topology: "solo",
                acceptance: ["combined.txt references alpha and beta"],
              },
            ],
            risks: [],
          });
        }

        if (role === "worker" && taskId !== null && taskId !== undefined) {
          const wt = turn.thread.worktree!.path;
          if (turn.turnIndex === 1) {
            workerThreadByTask.set(taskId, turn.thread.id);
            if (taskId === "alpha") {
              writeFileSync(join(wt, "alpha.txt"), "draft alpha\n");
            } else if (taskId === "beta") {
              writeFileSync(join(wt, "beta.txt"), "beta ok\n");
            } else if (taskId === "combine") {
              // Dependency-order merge guarantee: both alpha and beta MUST exist in combine's worktree!
              expect(existsSync(join(wt, "alpha.txt"))).toBe(true);
              expect(existsSync(join(wt, "beta.txt"))).toBe(true);
              writeFileSync(join(wt, "combined.txt"), "alpha + beta\n");
            }
            return fencedBlock("chorus-result", {
              summary: `Implemented ${taskId}`,
              filesChanged: [`${taskId}.txt`],
              checks: [],
              openQuestions: [],
            });
          }

          // Round 2 send_back fix turn on the SAME worker thread
          fixRoundThreads.push(turn.thread.id);
          revokeCallsAtFixTurn.push(
            revokeTokenSpy.current?.mock.calls.map(([token]) => token) ?? [],
          );
          expect(turn.prompt).toContain("Missing final marker");
          writeFileSync(join(wt, "alpha.txt"), "final alpha\n");
          return fencedBlock("chorus-result", {
            summary: "Fixed alpha per review feedback",
            filesChanged: ["alpha.txt"],
            checks: [{ command: "pnpm test", passed: true }],
            openQuestions: [],
          });
        }

        if (role === "reviewer" && taskId !== null && taskId !== undefined) {
          expect(turn.thread.mode).toBe("plan");
          const list = reviewerProfilesByTask.get(taskId) ?? [];
          list.push(turn.thread.profileId);
          reviewerProfilesByTask.set(taskId, list);

          if (taskId === "alpha" && turn.prompt.includes("Review round: 1")) {
            return fencedBlock("chorus-verdict", {
              decision: "fail",
              score: 65,
              summary: "alpha needs final marker",
              issues: [
                {
                  severity: "major",
                  file: "alpha.txt",
                  line: 1,
                  description: "Missing final marker",
                },
              ],
            });
          }
          return fencedBlock("chorus-verdict", {
            decision: "pass",
            score: 95,
            summary: "All acceptance criteria met",
            issues: [],
          });
        }

        throw new Error(`Unexpected turn: ${role}/${taskId}`);
      },
    });

    revokeTokenSpy.current = vi.spyOn(harness.bridge, "revokeToken");

    const created = await harness.service.create({
      projectId: harness.project.id,
      goal: "Ship alpha, beta and combined",
      // This run checks the integration check alone; teams/checkBeforeReview.test.ts has the other.
      options: defaultTeamOptions({ reviewersPerTask: 2, checkBeforeReview: false }),
    });

    const awaitingPlan = await harness.waitForRun(
      created.id,
      (run) => run.status === "awaiting_plan_approval",
    );
    expect(awaitingPlan.plan?.tasks.map((t) => t.id)).toEqual(["alpha", "beta", "combine"]);

    // Verify user can override an assignment before approving the plan
    await harness.service.assign({ runId: created.id, taskId: "beta", assignee: CODEX_REF });
    await harness.service.post({ runId: created.id, to: "all", text: "Looks good, ship it!" });
    await harness.service.approvePlan({ runId: created.id });

    const awaitingFinal = await harness.waitForRun(
      created.id,
      (run) => run.status === "awaiting_final_approval",
    );
    expect(awaitingFinal.summary).toContain("Shipped alpha, beta, combined");
    // One run after each merge; the integration check reuses the last, on all three tasks.
    expect(checked.map((files) => files.length)).toEqual([1, 2, 3]);

    // Verify send_back went to the EXACT same worker thread for alpha!
    expect(fixRoundThreads).toEqual([workerThreadByTask.get("alpha")]);

    // Each worker rested while reviewed, without losing its bridge token.
    for (const taskId of ["alpha", "beta", "combine"]) {
      expect(harness.restedThreads).toContain(workerThreadByTask.get(taskId));
    }
    const alphaWorkerToken = harness.turns.find(
      (turn) => turn.thread.id === workerThreadByTask.get("alpha") && turn.turnIndex === 1,
    )?.mcpToken;
    expect(alphaWorkerToken).toBeTruthy();
    // At the fix turn, the rested worker's token had not been revoked.
    expect(revokeCallsAtFixTurn[0]).not.toContain(alphaWorkerToken);

    // Verify cross-provider review (alpha worker was claude-main; reviewers must not be claude-main!)
    const alphaReviewers = reviewerProfilesByTask.get("alpha") ?? [];
    expect(alphaReviewers.length).toBe(4); // 2 reviewers * 2 rounds
    expect(alphaReviewers.every((profile) => profile !== "claude-main")).toBe(true);

    // Verify beta honored the user assignment override (codex-main)
    const tasks = harness.rig.store.listTeamTasks(created.id);
    expect(tasks.find((t) => t.id === "beta")?.assignee?.profileId).toBe("codex-main");
    expect(tasks.every((t) => t.status === "merged")).toBe(true);

    const finished = await harness.service.finish({ runId: created.id, action: "merge" });
    expect(finished.commit).toBeTruthy();
    expect(finished.url).toBeNull();
    expect(harness.rig.store.getTeamRun(created.id)?.status).toBe("completed");
    expect(harness.rig.store.getTeamRun(created.id)?.finalization).toEqual({
      action: "merge",
      ...finished,
    });
    expect(await harness.service.finish({ runId: created.id, action: "merge" })).toEqual(finished);
    await expect(
      harness.service.finish({ runId: created.id, action: "keep_branch" }),
    ).rejects.toThrow(/already finished/);
    expect(harness.repo.read("alpha.txt")).toBe("final alpha\n");
    expect(harness.repo.read("beta.txt")).toBe("beta ok\n");
    expect(harness.repo.read("combined.txt")).toBe("alpha + beta\n");

    await harness.service.shutdown();
  });

  it("recovers from invalid plan JSON or dependency cycles via 1 repair turn and rejects cyclic user replacement plans", async () => {
    let conductorCalls = 0;
    const harness = createTeamHarness({
      script: (turn) => {
        if (turn.thread.team?.role !== "conductor") throw new Error("unexpected");
        conductorCalls += 1;
        if (conductorCalls === 1) {
          // Cyclic plan!
          return fencedBlock("chorus-plan", {
            summary: "Bad cyclic plan",
            tasks: [
              {
                id: "a",
                title: "A",
                brief: "Do A",
                dependsOn: ["b"],
                area: ["a.ts"],
                kind: "implement",
                difficulty: "easy",
                topology: "solo",
                acceptance: ["A done"],
              },
              {
                id: "b",
                title: "B",
                brief: "Do B",
                dependsOn: ["a"],
                area: ["b.ts"],
                kind: "implement",
                difficulty: "easy",
                topology: "solo",
                acceptance: ["B done"],
              },
            ],
            risks: [],
          });
        }
        // Repair turn sees the cycle error and returns a valid DAG
        expect(turn.prompt).toContain("dependency cycle");
        return fencedBlock("chorus-plan", {
          summary: "Repaired plan",
          tasks: [
            {
              id: "a",
              title: "A",
              brief: "Do A",
              dependsOn: [],
              area: ["a.ts"],
              kind: "implement",
              difficulty: "easy",
              topology: "solo",
              acceptance: ["A done"],
            },
          ],
          risks: [],
        });
      },
    });

    const created = await harness.service.create({
      projectId: harness.project.id,
      goal: "Repair cyclic plan",
      options: defaultTeamOptions({ requirePlanApproval: true }),
    });

    const awaiting = await harness.waitForRun(
      created.id,
      (run) => run.status === "awaiting_plan_approval",
    );
    expect(conductorCalls).toBe(2);
    expect(awaiting.plan?.summary).toBe("Repaired plan");

    // Replacing with a cyclic plan on approvePlan must fail validation cleanly
    await expect(
      harness.service.approvePlan({
        runId: created.id,
        plan: {
          summary: "Bad user edit",
          tasks: [
            {
              id: "x",
              title: "X",
              brief: "Do X",
              dependsOn: ["x"],
              area: ["x.ts"],
              kind: "implement",
              difficulty: "easy",
              topology: "solo",
              acceptance: ["X done"],
            },
          ],
          risks: [],
        },
      }),
    ).rejects.toThrow(ValidationError);

    await harness.service.cancel({ runId: created.id });
    expect(harness.rig.store.getTeamRun(created.id)?.status).toBe("cancelled");
    expect(harness.rig.store.listTeamTasks(created.id).every((t) => t.status === "cancelled")).toBe(
      true,
    );
    await harness.service.shutdown();
  });

  it("supports rejectPlan, retryTask with note, skipTask, and final feedback re-entering planning", async () => {
    let planCount = 0;
    let taskAFailures = 0;
    const harness = createTeamHarness({
      script: (turn) => {
        const role = turn.thread.team?.role;
        const taskId = turn.thread.team?.taskId;

        if (role === "conductor") {
          if (turn.prompt.includes("Write the summary")) return "## Summary\nDone.";
          planCount += 1;
          if (planCount === 1) {
            return fencedBlock("chorus-plan", {
              summary: "Initial plan",
              tasks: [
                {
                  id: "first",
                  title: "First",
                  brief: "Write first.txt",
                  dependsOn: [],
                  area: ["first.txt"],
                  kind: "implement",
                  difficulty: "easy",
                  topology: "solo",
                  acceptance: ["first.txt exists"],
                },
              ],
              risks: [],
            });
          }
          if (planCount === 2) {
            expect(turn.prompt).toContain("Add optional task too");
            return fencedBlock("chorus-plan", {
              summary: "Revised plan",
              tasks: [
                {
                  id: "first",
                  title: "First",
                  brief: "Write first.txt",
                  dependsOn: [],
                  area: ["first.txt"],
                  kind: "implement",
                  difficulty: "easy",
                  topology: "solo",
                  acceptance: ["first.txt exists"],
                },
                {
                  id: "optional",
                  title: "Optional",
                  brief: "Optional step",
                  dependsOn: ["first"],
                  area: ["opt.txt"],
                  kind: "docs",
                  difficulty: "easy",
                  topology: "solo",
                  acceptance: ["opt.txt exists"],
                },
              ],
              risks: [],
            });
          }
          expect(turn.prompt).toContain("Also add follow-up");
          return fencedBlock("chorus-plan", {
            summary: "Follow-up plan",
            tasks: [
              {
                id: "first",
                title: "First",
                brief: "Write first.txt",
                dependsOn: [],
                area: ["first.txt"],
                kind: "implement",
                difficulty: "easy",
                topology: "solo",
                acceptance: ["first.txt exists"],
              },
              {
                id: "followup",
                title: "Follow-up",
                brief: "Write followup.txt",
                dependsOn: ["first"],
                area: ["followup.txt"],
                kind: "implement",
                difficulty: "easy",
                topology: "solo",
                acceptance: ["followup.txt exists"],
              },
            ],
            risks: [],
          });
        }

        if (role === "worker") {
          const wt = turn.thread.worktree!.path;
          if (taskId === "first" && taskAFailures < 2) {
            // Twice: a retryable error is tried once more before the user hears of it.
            taskAFailures += 1;
            return {
              runId: "fail-1",
              status: "failed",
              finalText: "",
              failure: { class: "provider_error", message: "transient crash", retryable: true },
              tokens: null,
            };
          }
          if (taskId === "first") expect(turn.prompt).toContain("Use UTF-8");
          writeFileSync(join(wt, `${taskId}.txt`), `content for ${taskId}\n`);
          return fencedBlock("chorus-result", {
            summary: `Done ${taskId}`,
            filesChanged: [`${taskId}.txt`],
            checks: [],
            openQuestions: [],
          });
        }

        return fencedBlock("chorus-verdict", {
          decision: "pass",
          score: 90,
          summary: "ok",
          issues: [],
        });
      },
    });

    const created = await harness.service.create({
      projectId: harness.project.id,
      goal: "Iterative workflow",
      options: defaultTeamOptions({ reviewersPerTask: 0 }),
    });

    await harness.waitForRun(created.id, (r) => r.status === "awaiting_plan_approval");
    await harness.service.rejectPlan({ runId: created.id, feedback: "Add optional task too" });

    await harness.waitForRun(
      created.id,
      (r) => r.status === "awaiting_plan_approval" && r.plan?.summary === "Revised plan",
    );
    await harness.service.skipTask({ runId: created.id, taskId: "optional" });
    await harness.service.approvePlan({ runId: created.id });

    // `first` crashes, and crashes again when tried once more -> escalates -> retry with note -> completes!
    // `optional` was skipped before plan approval and must stay skipped.
    const escalated = await harness.waitForTask(
      created.id,
      "first",
      (t) => t.status === "escalated",
    );
    expect(escalated.escalation).toContain("transient crash");
    await harness.service.retryTask({ runId: created.id, taskId: "first", note: "Use UTF-8" });

    await harness.waitForRun(created.id, (r) => r.status === "awaiting_final_approval");
    expect(
      harness.rig.store.listTeamTasks(created.id).find((t) => t.id === "optional")?.status,
    ).toBe("skipped");

    const workerTurnsBeforeFeedback = harness.turns.filter(
      (t) => t.thread.team?.role === "worker" && t.thread.team.taskId === "first",
    ).length;

    // Send final feedback -> re-enters planning -> preserves merged `first` and runs only `followup`
    await harness.service.feedback({ runId: created.id, text: "Also add follow-up" });
    await harness.waitForRun(
      created.id,
      (r) => r.status === "awaiting_plan_approval" && r.plan?.summary === "Follow-up plan",
    );
    await harness.service.approvePlan({ runId: created.id });
    await harness.waitForRun(created.id, (r) => r.status === "awaiting_final_approval");

    // Unchanged merged task `first` was preserved and NOT re-run
    const workerTurnsAfterFeedback = harness.turns.filter(
      (t) => t.thread.team?.role === "worker" && t.thread.team.taskId === "first",
    ).length;
    expect(workerTurnsAfterFeedback).toBe(workerTurnsBeforeFeedback);

    await harness.service.finish({ runId: created.id, action: "merge" });
    expect(harness.repo.read("first.txt")).toContain("content for first");
    expect(harness.repo.read("followup.txt")).toContain("content for followup");

    await harness.service.shutdown();
  });

  it("runs one agent at a time when memory is short, says so once, and completes", async () => {
    let runningWorkers = 0;
    let maxRunningWorkers = 0;
    const harness = createTeamHarness({
      memory: {
        freeBytes: () => MEMORY_RESERVE_BYTES + AGENT_MEMORY_BYTES,
      },
      script: async (turn) => {
        const role = turn.thread.team?.role;
        const taskId = turn.thread.team?.taskId;
        if (role === "conductor") {
          if (turn.prompt.includes("Write the summary")) return "## Summary\nDone.";
          return fencedBlock("chorus-plan", {
            summary: "Three independent tasks",
            tasks: ["one", "two", "three"].map((id) => ({
              id,
              title: `Task ${id}`,
              brief: `Write ${id}.txt`,
              dependsOn: [],
              area: [`${id}.txt`],
              kind: "implement",
              difficulty: "easy",
              topology: "solo",
              acceptance: [`${id}.txt exists`],
            })),
            risks: [],
          });
        }
        if (role === "worker" && taskId !== null && taskId !== undefined) {
          runningWorkers += 1;
          maxRunningWorkers = Math.max(maxRunningWorkers, runningWorkers);
          try {
            await new Promise((resolve) => setTimeout(resolve, 30));
            writeFileSync(join(turn.thread.worktree!.path, `${taskId}.txt`), `${taskId}\n`);
            return fencedBlock("chorus-result", {
              summary: `Done ${taskId}`,
              filesChanged: [`${taskId}.txt`],
              checks: [],
              openQuestions: [],
            });
          } finally {
            runningWorkers -= 1;
          }
        }
        throw new Error(`Unexpected turn: ${role}/${taskId}`);
      },
    });

    const created = await harness.service.create({
      projectId: harness.project.id,
      goal: "Three tasks, little memory",
      options: defaultTeamOptions({
        maxParallel: 3,
        reviewersPerTask: 0,
        requirePlanApproval: true,
        requireFinalApproval: false,
      }),
    });
    await harness.waitForRun(created.id, (r) => r.status === "awaiting_plan_approval");
    await harness.service.approvePlan({ runId: created.id });
    const completed = await harness.waitForRun(created.id, (r) => r.status === "completed");

    expect(completed.status).toBe("completed");
    expect(maxRunningWorkers).toBe(1);
    expect(harness.rig.store.listTeamTasks(created.id).every((t) => t.status === "merged")).toBe(
      true,
    );
    const shortNotices = harness.rig.store
      .listTeamMessages(created.id, { limit: 100 })
      .filter((message) => message.text.startsWith("Memory is short:"));
    expect(shortNotices).toHaveLength(1);
    expect(shortNotices[0]?.text).toBe("Memory is short: running 1 agent at a time instead of 3.");
    await harness.service.shutdown();
  });
});
