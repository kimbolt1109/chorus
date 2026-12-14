import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

import { resultReply, taskFileFor } from "@/infrastructure/providers/replay/teamReplies.js";
import type { ReplayScenario } from "@/infrastructure/providers/replay/scenarios.js";
import type { TeamOptions, TeamPlan } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { removeTempDirs, repoAt } from "@tests/support/gitRepo.js";

import { startPipelineHarness, type PipelineHarness } from "./pipelineHarness.js";

vi.setConfig({ testTimeout: 120_000 });

const opened: PipelineHarness[] = [];

async function pipelineHarness(scenarios: ReplayScenario[] = []): Promise<PipelineHarness> {
  const started = await startPipelineHarness({ scenarios });
  opened.push(started);
  return started;
}

afterEach(async () => {
  for (const harness of opened.splice(0)) {
    await harness.close().catch(() => undefined);
  }
  removeTempDirs();
});

const TASK_ID = "staged-feature";

const CLAUDE = { profileId: "claude", model: "replay-fast" };
const CODEX = { profileId: "codex", model: "replay-fast" };
const AGY = { profileId: "agy", model: "replay-fast" };

function teamOptions(overrides: Partial<TeamOptions> = {}): Partial<TeamOptions> {
  return {
    conductor: CLAUDE,
    routing: {
      easy: [CLAUDE, CODEX, AGY],
      medium: [CLAUDE, CODEX, AGY],
      hard: [CLAUDE, CODEX, AGY],
      hardest: [CLAUDE, CODEX, AGY],
      reviewers: [CODEX, AGY, CLAUDE],
      judges: [AGY, CODEX, CLAUDE],
    },
    maxParallel: 3,
    reviewersPerTask: 1,
    maxReviewRounds: 1,
    passScore: 80,
    requirePlanApproval: true,
    requireFinalApproval: true,
    checkCommand: null,
    usageCutoffPercent: 100,
    ...overrides,
  };
}

/** The plan a test approves instead of the replay proposal: three stages in one worktree. */
const THREE_STAGES: TeamPlan = {
  summary: "Three stages in one shared worktree",
  tasks: [
    {
      id: TASK_ID,
      title: "Research, implement and test the change",
      brief: "Run the three stages in order in a single worktree",
      dependsOn: [],
      area: [
        "staged-feature-research.txt",
        "staged-feature-implement.txt",
        "staged-feature-test.txt",
      ],
      kind: "implement",
      difficulty: "medium",
      topology: "pipeline",
      stages: [
        {
          id: "research",
          title: "Research the change",
          brief: "Write the research notes",
          kind: "research",
          difficulty: "easy",
          acceptance: ["staged-feature-research.txt exists"],
        },
        {
          id: "implement",
          title: "Implement the change",
          brief: "Implement what the research notes describe",
          kind: "implement",
          difficulty: "medium",
          acceptance: ["staged-feature-implement.txt exists"],
        },
        {
          id: "test",
          title: "Test the change",
          brief: "Test the implementation",
          kind: "test",
          difficulty: "easy",
          acceptance: ["staged-feature-test.txt exists"],
        },
      ],
      acceptance: ["Every stage file exists in the worktree"],
    },
  ],
  risks: [],
};

/**
 * The second of three stages stalls long enough for the test to close the app while the worker
 * is mid-turn, and writes the same file the built-in replay result would.
 */
const SLOW_SECOND_STAGE: ReplayScenario = {
  id: "slow-second-stage",
  title: "Slow second stage",
  match: "Pipeline stage 2 of 3",
  steps: [
    { type: "delay", ms: 4_000 },
    {
      type: "file_change",
      path: taskFileFor(TASK_ID, "implement"),
      content: `Replay output for task ${TASK_ID} stage implement.\n`,
    },
    { type: "text", text: resultReply(TASK_ID, "implement") },
  ],
};

/** The replay polish stage fails once, so `teams.retryTask` has to resume it. */
const FAIL_SECOND_OF_TWO: ReplayScenario = {
  id: "fail-second-of-two",
  title: "Second of two stages fails",
  match: "Pipeline stage 2 of 2",
  steps: [
    {
      type: "fail",
      failure: {
        class: "provider_error",
        message: "the replay polish stage crashed",
        retryable: true,
      },
    },
  ],
};

/** The retried polish stage succeeds; it is tried first because the retry note is in its prompt. */
const RETRIED_SECOND_OF_TWO: ReplayScenario = {
  id: "retried-second-of-two",
  title: "Second of two stages after the retry",
  match: "User retry note",
  steps: [
    {
      type: "file_change",
      path: taskFileFor(TASK_ID, "polish"),
      content: `Replay output for task ${TASK_ID} stage polish.\n`,
    },
    { type: "text", text: resultReply(TASK_ID, "polish") },
  ],
};

function countCommits(
  repo: { git(...args: string[]): string },
  branch: string,
  text: string,
): number {
  return repo
    .git("log", "--format=%s", branch)
    .split("\n")
    .filter((line) => line.includes(text)).length;
}

describe("Team pipeline: one worktree, sequential stages, and stage recovery", () => {
  it("keeps OpenCode effort choices through teams.create and the streamed run", async () => {
    const harness = await pipelineHarness();
    const muse = { profileId: "opencode", model: "opencode-go/muse-ember-1.1-free" };
    const toggle = { profileId: "opencode", model: "opencode-go/minimax-m3" };
    const options = teamOptions({
      routing: {
        easy: [
          { ...muse, effort: "minimal" },
          { ...toggle, effort: "none" },
        ],
        medium: [muse],
        hard: [{ ...toggle, effort: "thinking" }],
        hardest: [{ ...muse, effort: "max" }],
        reviewers: [CODEX],
        judges: [CLAUDE],
      },
    });
    const created = await harness.createRun("Plan work for different effort levels", options);
    expect(created.options).toEqual(options);
    const run = await harness.waitForRun(created.id, (r) => r.status === "awaiting_plan_approval");
    expect(run.options).toEqual(options);
  });

  it("runs three stages in one shared worktree, commits each stage, and merges the task", async () => {
    const harness = await pipelineHarness();
    const run = await harness.createRun("Run the pipeline stages for the release", teamOptions());
    await harness.waitForRun(run.id, (current) => current.status === "awaiting_plan_approval");
    await harness.approvePlan(run.id, THREE_STAGES);

    const afterFirst = await harness.waitForTask(
      run.id,
      TASK_ID,
      (task) => task.pipeline?.completedStages.length === 1,
    );
    const worktreePath = afterFirst.pipeline?.worktreePath ?? "";
    expect(worktreePath.length).toBeGreaterThan(0);

    // Stage 0 committed its own file, and stage 1 has not written yet.
    expect(existsSync(join(worktreePath, taskFileFor(TASK_ID, "research")))).toBe(true);
    expect(existsSync(join(worktreePath, taskFileFor(TASK_ID, "implement")))).toBe(false);
    expect(afterFirst.pipeline?.currentStageIndex).toBe(1);
    expect(afterFirst.attempts).toBe(0);

    const afterSecond = await harness.waitForTask(
      run.id,
      TASK_ID,
      (task) => (task.pipeline?.completedStages.length ?? 0) >= 2,
    );
    // Every stage keeps using the worktree the first stage created.
    expect(afterSecond.pipeline?.worktreePath).toBe(worktreePath);
    expect(existsSync(join(worktreePath, taskFileFor(TASK_ID, "research")))).toBe(true);
    expect(existsSync(join(worktreePath, taskFileFor(TASK_ID, "implement")))).toBe(true);
    expect(afterSecond.attempts).toBe(0);

    const finished = await harness.waitForRun(
      run.id,
      (current) => current.status === "awaiting_final_approval",
      90_000,
    );
    const task = harness.task(run.id, TASK_ID);
    expect(task).not.toBeNull();
    const merged = task!;
    expect(merged.status).toBe("merged");
    expect(merged.pipeline?.completedStages.map((stage) => stage.stageId)).toEqual([
      "research",
      "implement",
      "test",
    ]);
    expect(merged.pipeline?.currentStageIndex).toBe(3);
    expect(merged.pipeline?.worktreePath).toBe(worktreePath);

    // The stage outputs were carried into the task result in stage order.
    expect(merged.result?.summary).toContain("Stage research (Research the change)");
    expect(merged.result?.summary).toContain("Stage implement (Implement the change)");
    expect(merged.result?.summary).toContain("Stage test (Test the change)");
    expect(merged.result?.filesChanged).toEqual([
      taskFileFor(TASK_ID, "research"),
      taskFileFor(TASK_ID, "implement"),
      taskFileFor(TASK_ID, "test"),
    ]);

    // One commit per stage on the task branch, and every stage file on the integration branch.
    const branch = merged.branch ?? "";
    expect(branch.length).toBeGreaterThan(0);
    for (const stageId of ["research", "implement", "test"]) {
      expect(countCommits(harness.repo, branch, `stage ${stageId}`)).toBe(1);
      expect(
        harness.repo.git("show", `${finished.integrationBranch}:${taskFileFor(TASK_ID, stageId)}`),
      ).toContain(`task ${TASK_ID} stage ${stageId}`);
    }

    // Cross-provider read-only review of the finished pipeline.
    const verdict = merged.verdicts[0];
    expect(verdict).toBeDefined();
    expect(verdict!.decision).toBe("pass");
    expect(verdict!.independent).toBe(true);
    expect(verdict!.reviewer.profileId).not.toBe(merged.assignee?.profileId);

    const result = await harness.finish(run.id, "merge");
    expect(result.commit).toBeTruthy();
    for (const stageId of ["research", "implement", "test"]) {
      expect(harness.repo.read(taskFileFor(TASK_ID, stageId))).toContain(
        `task ${TASK_ID} stage ${stageId}`,
      );
    }
  });

  it("resumes the running stage after a restart and never re-runs the completed one", async () => {
    const harness = await pipelineHarness([SLOW_SECOND_STAGE]);
    const run = await harness.createRun("Run the pipeline stages across a restart", teamOptions());
    await harness.waitForRun(run.id, (current) => current.status === "awaiting_plan_approval");
    await harness.approvePlan(run.id, THREE_STAGES);

    const afterFirst = await harness.waitForTask(
      run.id,
      TASK_ID,
      (task) => task.pipeline?.completedStages.length === 1,
    );
    const worktreePath = afterFirst.pipeline?.worktreePath ?? "";
    const branch = afterFirst.branch ?? "";
    expect(existsSync(join(worktreePath, taskFileFor(TASK_ID, "research")))).toBe(true);

    // Stage 1 is now mid-turn on the stalled scenario; close the app like a crash would.
    await harness.waitForTask(
      run.id,
      TASK_ID,
      (task) => task.status === "running" && task.pipeline?.currentStageIndex === 1,
    );
    await harness.restart();

    const recovered = await harness.waitForTask(
      run.id,
      TASK_ID,
      (task) => (task.pipeline?.completedStages.length ?? 0) === 1 && task.status !== "escalated",
    );
    expect(recovered.pipeline?.completedStages.map((stage) => stage.stageId)).toEqual(["research"]);
    expect(recovered.pipeline?.worktreePath).toBe(worktreePath);
    expect(recovered.escalation).toBeNull();
    // Stage 0 completed once: its hand-off notice was never posted again.
    expect(
      harness
        .messages(run.id)
        .filter((message) =>
          message.text.includes("Pipeline stage 1/3 (Research the change) finished"),
        ),
    ).toHaveLength(1);

    const finished = await harness.waitForRun(
      run.id,
      (current) => current.status === "awaiting_final_approval",
      90_000,
    );
    const task = harness.task(run.id, TASK_ID)!;
    expect(task.pipeline?.completedStages.map((stage) => stage.stageId)).toEqual([
      "research",
      "implement",
      "test",
    ]);
    expect(task.pipeline?.worktreePath).toBe(worktreePath);
    for (const stageId of ["research", "implement", "test"]) {
      expect(countCommits(harness.repo, branch, `stage ${stageId}`)).toBe(1);
      expect(
        harness.repo.git("show", `${finished.integrationBranch}:${taskFileFor(TASK_ID, stageId)}`),
      ).toContain(`task ${TASK_ID} stage ${stageId}`);
    }
  });

  it("keeps the completed stages when a failed stage is retried", async () => {
    const harness = await pipelineHarness([RETRIED_SECOND_OF_TWO, FAIL_SECOND_OF_TWO]);
    const run = await harness.createRun("Run the pipeline draft and polish", teamOptions());
    await harness.waitForRun(run.id, (current) => current.status === "awaiting_plan_approval");
    // Keep the replay plan: two stages, draft then polish.
    await harness.approvePlan(run.id);

    const escalated = await harness.waitForTask(
      run.id,
      TASK_ID,
      (task) => task.status === "escalated",
      90_000,
    );
    expect(escalated.escalation).toContain('Pipeline stage "polish" (2/2) failed');
    expect(escalated.pipeline?.completedStages.map((stage) => stage.stageId)).toEqual(["draft"]);
    const worktreePath = escalated.pipeline?.worktreePath ?? "";
    expect(existsSync(join(worktreePath, taskFileFor(TASK_ID, "draft")))).toBe(true);

    await harness.retryTask(run.id, TASK_ID, "Keep the draft and only rerun the polish stage");
    // The shared worktree holding the draft commit survived the retry, and the draft is kept.
    expect(existsSync(worktreePath)).toBe(true);
    expect(existsSync(join(worktreePath, taskFileFor(TASK_ID, "draft")))).toBe(true);
    const retried = harness.task(run.id, TASK_ID)!;
    expect(retried.escalation).toBeNull();
    expect(retried.pipeline?.completedStages.map((stage) => stage.stageId)).toEqual(["draft"]);

    await harness.waitForRun(
      run.id,
      (current) => current.status === "awaiting_final_approval",
      90_000,
    );
    const completed = harness.task(run.id, TASK_ID)!;
    expect(completed.pipeline?.completedStages.map((stage) => stage.stageId)).toEqual([
      "draft",
      "polish",
    ]);
    expect(completed.pipeline?.currentStageIndex).toBe(2);
    expect(completed.pipeline?.worktreePath).toBe(worktreePath);
    const branch = completed.branch ?? "";
    expect(countCommits(harness.repo, branch, "stage draft")).toBe(1);
    expect(countCommits(harness.repo, branch, "stage polish")).toBe(1);
    expect(
      harness.repo.git("show", `${run.integrationBranch}:${taskFileFor(TASK_ID, "draft")}`),
    ).toContain(`task ${TASK_ID} stage draft`);
    expect(
      harness.repo.git("show", `${run.integrationBranch}:${taskFileFor(TASK_ID, "polish")}`),
    ).toContain(`task ${TASK_ID} stage polish`);
  });

  it("cleans dirty leftovers and reattaches an existing branch when its worktree dir was deleted before retry", async () => {
    const harness = await pipelineHarness([RETRIED_SECOND_OF_TWO, FAIL_SECOND_OF_TWO]);
    const run = await harness.createRun("Run the pipeline draft and polish", teamOptions());
    await harness.waitForRun(run.id, (current) => current.status === "awaiting_plan_approval");
    await harness.approvePlan(run.id);

    const escalated = await harness.waitForTask(
      run.id,
      TASK_ID,
      (task) => task.status === "escalated",
      90_000,
    );
    const oldWorktreePath = escalated.pipeline?.worktreePath ?? "";
    expect(existsSync(oldWorktreePath)).toBe(true);

    // Leave a dirty untracked file and then delete the directory without pruning git metadata.
    writeFileSync(join(oldWorktreePath, "stray-leftover.tmp"), "dirty\n", "utf8");
    rmSync(oldWorktreePath, { recursive: true, force: true });
    expect(existsSync(oldWorktreePath)).toBe(false);

    await harness.retryTask(run.id, TASK_ID, "Recover from missing worktree directory");
    await harness.waitForRun(
      run.id,
      (current) => current.status === "awaiting_final_approval",
      90_000,
    );

    const completed = harness.task(run.id, TASK_ID)!;
    expect(completed.pipeline?.completedStages.map((stage) => stage.stageId)).toEqual([
      "draft",
      "polish",
    ]);
    expect(
      harness.repo.git("show", `${run.integrationBranch}:${taskFileFor(TASK_ID, "draft")}`),
    ).toContain(`task ${TASK_ID} stage draft`);
    expect(
      harness.repo.git("show", `${run.integrationBranch}:${taskFileFor(TASK_ID, "polish")}`),
    ).toContain(`task ${TASK_ID} stage polish`);
  });

  it("never resets a directory that git does not list as a worktree of the project, even inside another work tree", async () => {
    const harness = await pipelineHarness([RETRIED_SECOND_OF_TWO, FAIL_SECOND_OF_TWO]);
    const run = await harness.createRun("Run the pipeline draft and polish", teamOptions());
    await harness.waitForRun(run.id, (current) => current.status === "awaiting_plan_approval");
    await harness.approvePlan(run.id);
    const escalated = await harness.waitForTask(
      run.id,
      TASK_ID,
      (task) => task.status === "escalated",
      90_000,
    );
    const recordedPath = escalated.pipeline?.worktreePath ?? "";

    // The recorded path now names a plain directory inside somebody else's repository, holding
    // uncommitted work that a hard reset and clean would destroy.
    rmSync(recordedPath, { recursive: true, force: true });
    harness.repo.git("worktree", "prune");
    const outer = repoAt(dirname(recordedPath));
    outer.git("init", "--quiet", "--initial-branch=main");
    outer.git("config", "user.name", "Other User");
    outer.git("config", "user.email", "other@example.com");
    mkdirSync(recordedPath, { recursive: true });
    const notes = join(recordedPath, "notes.txt");
    writeFileSync(notes, "committed\n");
    outer.git("add", "--", `${basename(recordedPath)}/notes.txt`);
    outer.git("commit", "--quiet", "--message", "someone else's work");
    writeFileSync(notes, "uncommitted edit that must survive\n");
    writeFileSync(join(recordedPath, "scratch.tmp"), "untracked file that must survive\n");

    await harness.retryTask(run.id, TASK_ID, "Resume after the worktree directory was replaced");
    await harness.waitForRun(
      run.id,
      (current) => current.status === "awaiting_final_approval",
      90_000,
    );

    expect(readFileSync(notes, "utf8")).toBe("uncommitted edit that must survive\n");
    expect(existsSync(join(recordedPath, "scratch.tmp"))).toBe(true);
    const completed = harness.task(run.id, TASK_ID)!;
    expect(completed.pipeline?.worktreePath).not.toBe(recordedPath);
    expect(completed.pipeline?.completedStages.map((stage) => stage.stageId)).toEqual([
      "draft",
      "polish",
    ]);
  });
});
