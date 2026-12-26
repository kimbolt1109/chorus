import { noChangeVerdict } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { aProject, aProviderEntry, aTeamRun, aTeamTask } from "@tests/support/entities.js";
import { createStreamRig } from "@tests/support/streams.js";

import {
  authoredBrief,
  buildRoutingContext,
  deriveDefaultOptions,
  TeamPersistence,
  withRetryNote,
} from "./teamPersistence.js";

describe("TeamPersistence.resetInterruptedTasks", () => {
  it("requests a fresh review for an unmerged task that used the worker's provider", () => {
    const rig = createStreamRig();
    try {
      const persistence = new TeamPersistence(rig.store, rig.unitOfWork);
      const run = aTeamRun();
      const worker = { profileId: "worker", model: "model-a" };
      const reviewer = { profileId: "other-account", model: "model-b" };
      const secondAccount = aProviderEntry(reviewer.profileId);
      const routing = buildRoutingContext(
        [
          aProviderEntry(worker.profileId),
          {
            ...secondAccount,
            capabilities: { ...secondAccount.capabilities, permissionModes: ["plan"] },
          },
        ],
        {},
        run.options.usageCutoffPercent,
      );
      const task = aTeamTask({
        runId: run.id,
        status: "merging",
        assignee: worker,
        reviewRound: 1,
        verdicts: [
          {
            id: "old-review",
            taskId: "task-1",
            round: 1,
            reviewer,
            threadId: "review-thread",
            independent: true,
            at: run.updatedAt,
            decision: "pass",
            score: 100,
            summary: "Looks right",
            issues: [],
          },
        ],
      });
      rig.unitOfWork.run((tx) => {
        tx.putProject(aProject());
        tx.putTeamRun(run);
        tx.putTeamTask(task);
      });

      expect(persistence.resetInterruptedTasks(run, routing)).toBe(true);
      expect(persistence.listTasks(run.id)).toEqual([
        expect.objectContaining({ status: "awaiting_review", verdicts: task.verdicts }),
      ]);
    } finally {
      rig.store.close();
    }
  });
});

describe("TeamPersistence.resetInterruptedTasks with Uriel's own verdict", () => {
  it("does not ask for another review of a round that changed nothing", () => {
    const rig = createStreamRig();
    try {
      const persistence = new TeamPersistence(rig.store, rig.unitOfWork);
      const run = aTeamRun();
      const worker = { profileId: "worker", model: "model-a" };
      const routing = buildRoutingContext(
        [aProviderEntry(worker.profileId)],
        {},
        run.options.usageCutoffPercent,
      );
      const verdict = noChangeVerdict({
        id: "none",
        taskId: "task-1",
        round: 1,
        threadId: "worker-thread",
        at: run.updatedAt,
      });
      const task = aTeamTask({
        runId: run.id,
        status: "reviewed",
        assignee: worker,
        reviewRound: 1,
        verdicts: [verdict],
      });
      rig.unitOfWork.run((tx) => {
        tx.putProject(aProject());
        tx.putTeamRun(run);
        tx.putTeamTask(task);
      });

      persistence.resetInterruptedTasks(run, routing);

      expect(persistence.listTasks(run.id)[0]?.status).toBe("reviewed");
    } finally {
      rig.store.close();
    }
  });
});

describe("team brief sections", () => {
  it("returns the authored brief unchanged when Chorus appended nothing", () => {
    expect(authoredBrief("Write first.txt")).toBe("Write first.txt");
  });

  it("appends a retry note as its own section and strips it for comparison", () => {
    const brief = withRetryNote("Write first.txt", "  Use UTF-8  ");

    expect(brief).toContain("Use UTF-8");
    expect(authoredBrief(brief)).toBe("Write first.txt");
  });

  it("keeps the brief as-is for an empty retry note", () => {
    expect(withRetryNote("Write first.txt", "   ")).toBe("Write first.txt");
  });

  it("strips a debate synthesis section as well", () => {
    const brief = `Write first.txt\n\n## Synthesized Approach (from team debate)\nPrefer streaming`;

    expect(authoredBrief(brief)).toBe("Write first.txt");
  });

  it("strips both appended sections when a debate task is retried", () => {
    const brief = withRetryNote(
      "Write first.txt\n\n## Synthesized Approach (from team debate)\nPrefer streaming",
      "Use UTF-8",
    );

    expect(authoredBrief(brief)).toBe("Write first.txt");
  });
});

describe("deriveDefaultOptions", () => {
  it("excludes replay when real enabled providers exist and prefers claude as conductor", () => {
    const agy = {
      ...aProviderEntry("agy"),
      profile: { ...aProviderEntry("agy").profile, id: "agy", kind: "acp" as const, enabled: true },
    };
    const codex = {
      ...aProviderEntry("codex"),
      profile: {
        ...aProviderEntry("codex").profile,
        id: "codex",
        kind: "codex" as const,
        enabled: true,
      },
    };
    const claude = {
      ...aProviderEntry("claude"),
      profile: {
        ...aProviderEntry("claude").profile,
        id: "claude",
        kind: "claude" as const,
        enabled: true,
      },
    };
    const replay = {
      ...aProviderEntry("replay"),
      profile: {
        ...aProviderEntry("replay").profile,
        id: "replay",
        kind: "replay" as const,
        enabled: true,
      },
    };

    const options = deriveDefaultOptions([agy, codex, replay, claude]);
    expect(options).not.toBeNull();
    expect(options!.conductor.profileId).toBe("claude");
    expect(options!.routing.easy.map((r) => r.profileId)).toEqual(["claude", "agy", "codex"]);
    expect(options!.routing.easy.some((r) => r.profileId === "replay")).toBe(false);
  });

  it("falls back to replay with replay-fast when only replay is enabled", () => {
    const disabledClaude = {
      ...aProviderEntry("claude"),
      profile: {
        ...aProviderEntry("claude").profile,
        id: "claude",
        kind: "claude" as const,
        enabled: false,
      },
    };
    const replay = {
      ...aProviderEntry("replay"),
      profile: {
        ...aProviderEntry("replay").profile,
        id: "replay",
        kind: "replay" as const,
        enabled: true,
      },
    };

    const options = deriveDefaultOptions([disabledClaude, replay]);
    expect(options).not.toBeNull();
    expect(options!.conductor).toEqual({ profileId: "replay", model: "replay-fast" });
    expect(options!.routing.easy).toEqual([{ profileId: "replay", model: "replay-fast" }]);
  });
});

describe("TeamPersistence.applyPlan", () => {
  it("preserves unchanged merged tasks by default and resets attempts on replanned non-merged tasks", () => {
    const rig = createStreamRig();
    const persistence = new TeamPersistence(rig.store, rig.unitOfWork);
    const run = aTeamRun({ id: "run-1" });
    rig.unitOfWork.run((tx) => {
      tx.putProject(aProject());
      tx.putTeamRun(run);
      tx.putTeamTask(
        aTeamTask({
          runId: "run-1",
          id: "t-merged",
          status: "merged",
          attempts: 2,
          planned: {
            id: "t-merged",
            title: "Merged",
            brief: withRetryNote("Keep this work", "old retry note"),
            dependsOn: [],
            area: ["a.ts"],
            kind: "implement",
            difficulty: "easy",
            topology: "solo",
            acceptance: ["works"],
          },
        }),
      );
      tx.putTeamTask(
        aTeamTask({
          runId: "run-1",
          id: "t-failed",
          status: "escalated",
          attempts: 3,
          planned: {
            id: "t-failed",
            title: "Failed",
            brief: "Old brief",
            dependsOn: [],
            area: ["b.ts"],
            kind: "implement",
            difficulty: "easy",
            topology: "solo",
            acceptance: ["works"],
          },
        }),
      );
    });

    const applied = persistence.applyPlan(
      "run-1",
      {
        summary: "Revised",
        tasks: [
          {
            id: "t-merged",
            title: "Merged",
            brief: "Keep this work",
            dependsOn: [],
            area: ["a.ts"],
            kind: "implement",
            difficulty: "easy",
            topology: "solo",
            acceptance: ["works"],
          },
          {
            id: "t-failed",
            title: "Failed",
            brief: "Updated brief",
            dependsOn: [],
            area: ["b.ts"],
            kind: "implement",
            difficulty: "easy",
            topology: "solo",
            acceptance: ["works"],
          },
        ],
        risks: [],
      },
      (current) => ({ ...current, status: "awaiting_plan_approval" }),
    );

    expect(applied).not.toBeNull();
    const merged = applied!.tasks.find((t) => t.id === "t-merged");
    const replanned = applied!.tasks.find((t) => t.id === "t-failed");
    expect(merged?.status).toBe("merged");
    expect(merged?.attempts).toBe(2);
    expect(replanned?.status).toBe("pending");
    expect(replanned?.attempts).toBe(0);
    rig.store.close();
  });

  it("does not preserve a merged task when its topology or stages change", () => {
    const rig = createStreamRig();
    try {
      const persistence = new TeamPersistence(rig.store, rig.unitOfWork);
      const run = aTeamRun({ id: "run-1" });
      rig.unitOfWork.run((tx) => {
        tx.putProject(aProject());
        tx.putTeamRun(run);
        tx.putTeamTask(
          aTeamTask({
            runId: "run-1",
            id: "t-1",
            status: "merged",
            planned: {
              id: "t-1",
              title: "Feature",
              brief: "Build it",
              dependsOn: [],
              area: ["a.ts"],
              kind: "implement",
              difficulty: "medium",
              topology: "solo",
              acceptance: ["works"],
            },
          }),
        );
      });

      const applied = persistence.applyPlan(
        "run-1",
        {
          summary: "Now a pipeline",
          tasks: [
            {
              id: "t-1",
              title: "Feature",
              brief: "Build it",
              dependsOn: [],
              area: ["a.ts"],
              kind: "implement",
              difficulty: "medium",
              topology: "pipeline",
              stages: [
                {
                  id: "s1",
                  title: "Research",
                  brief: "Research",
                  kind: "research",
                  difficulty: "easy",
                  acceptance: ["notes"],
                },
                {
                  id: "s2",
                  title: "Implement",
                  brief: "Code",
                  kind: "implement",
                  difficulty: "medium",
                  acceptance: ["works"],
                },
              ],
              acceptance: ["works"],
            },
          ],
          risks: [],
        },
        (current) => current,
      );

      expect(applied?.tasks[0]?.status).toBe("pending");
      expect(applied?.tasks[0]?.planned.topology).toBe("pipeline");
    } finally {
      rig.store.close();
    }
  });
});

describe("TeamPersistence pipeline recovery and retry", () => {
  const pipelinePlanned = {
    id: "p-1",
    title: "Pipeline feature",
    brief: "Do two stages",
    dependsOn: [],
    area: ["a.ts"],
    kind: "implement" as const,
    difficulty: "medium" as const,
    topology: "pipeline" as const,
    stages: [
      {
        id: "draft",
        title: "Draft",
        brief: "Draft it",
        kind: "implement" as const,
        difficulty: "easy" as const,
        acceptance: ["draft exists"],
      },
      {
        id: "polish",
        title: "Polish",
        brief: "Polish it",
        kind: "test" as const,
        difficulty: "easy" as const,
        acceptance: ["polish exists"],
      },
    ],
    acceptance: ["done"],
  };

  it("resumes a pipeline interrupted during review send-back at reviewed while preserving the worker thread", () => {
    const rig = createStreamRig();
    try {
      const persistence = new TeamPersistence(rig.store, rig.unitOfWork);
      const run = aTeamRun({ id: "run-1" });
      const routing = buildRoutingContext(
        [aProviderEntry("claude"), aProviderEntry("codex")],
        {},
        90,
      );
      const task = aTeamTask({
        runId: run.id,
        id: "p-1",
        planned: pipelinePlanned,
        status: "running",
        assignee: { profileId: "claude", model: "m1" },
        activeThreadId: null,
        branch: "chorus/p-1",
        attempts: 1,
        reviewRound: 1,
        pipeline: {
          worktreePath: "/tmp/wt-p1",
          baseRef: "abc123",
          currentStageIndex: 2,
          completedStages: [
            {
              stageId: "draft",
              title: "Draft",
              threadId: "th-s1",
              assignee: { profileId: "claude", model: "m1" },
              result: {
                summary: "Draft done",
                filesChanged: ["draft.txt"],
                checks: [],
                openQuestions: [],
              },
              completedAt: run.updatedAt,
            },
            {
              stageId: "polish",
              title: "Polish",
              threadId: "th-s2",
              assignee: { profileId: "codex", model: "m2" },
              result: {
                summary: "Polish done",
                filesChanged: ["polish.txt"],
                checks: [],
                openQuestions: [],
              },
              completedAt: run.updatedAt,
            },
          ],
        },
      });
      rig.unitOfWork.run((tx) => {
        tx.putProject(aProject());
        tx.putTeamRun(run);
        tx.putTeamTask(task);
      });

      persistence.resetInterruptedTasks(run, routing, 2);
      const recovered = persistence.listTasks(run.id)[0]!;
      expect(recovered.status).toBe("reviewed");
      expect(recovered.activeThreadId).toBe("th-s2");

      // Once attempts reach maxRecoveryAttempts, escalate instead of looping forever.
      persistence.updateTask(run.id, task.id, (current) => ({
        ...current,
        status: "running",
        attempts: 2,
      }));
      persistence.resetInterruptedTasks(run, routing, 2);
      const escalated = persistence.listTasks(run.id)[0]!;
      expect(escalated.status).toBe("escalated");
      expect(escalated.escalation).toContain("review fixes");
    } finally {
      rig.store.close();
    }
  });

  it("resets attempts and re-runs the final stage when retrying a post-review escalated pipeline", () => {
    const rig = createStreamRig();
    try {
      const persistence = new TeamPersistence(rig.store, rig.unitOfWork);
      const run = aTeamRun({ id: "run-1" });
      const task = aTeamTask({
        runId: run.id,
        id: "p-1",
        planned: pipelinePlanned,
        status: "escalated",
        assignee: { profileId: "codex", model: "m2" },
        activeThreadId: "th-s2",
        branch: "chorus/p-1",
        attempts: 2,
        reviewRound: 2,
        reviewedCommit: "def456",
        result: { summary: "old", filesChanged: ["polish.txt"], checks: [], openQuestions: [] },
        escalation: "Review failed after max rounds",
        pipeline: {
          worktreePath: "/tmp/wt-p1",
          baseRef: "abc123",
          currentStageIndex: 2,
          completedStages: [
            {
              stageId: "draft",
              title: "Draft",
              threadId: "th-s1",
              assignee: { profileId: "claude", model: "m1" },
              result: {
                summary: "Draft done",
                filesChanged: ["draft.txt"],
                checks: [],
                openQuestions: [],
              },
              completedAt: run.updatedAt,
            },
            {
              stageId: "polish",
              title: "Polish",
              threadId: "th-s2",
              assignee: { profileId: "codex", model: "m2" },
              result: {
                summary: "Polish done",
                filesChanged: ["polish.txt"],
                checks: [],
                openQuestions: [],
              },
              completedAt: run.updatedAt,
            },
          ],
        },
      });
      rig.unitOfWork.run((tx) => {
        tx.putProject(aProject());
        tx.putTeamRun(run);
        tx.putTeamTask(task);
      });

      expect(persistence.resetTaskForRetry(run.id, task.id, "Fix the edge case")).toBe(true);
      const retried = persistence.listTasks(run.id)[0]!;
      expect(retried.status).toBe("ready");
      expect(retried.attempts).toBe(0);
      expect(retried.reviewRound).toBe(0);
      expect(retried.activeThreadId).toBeNull();
      expect(retried.result).toBeNull();
      expect(retried.verdicts).toEqual([]);
      expect(retried.reviewedCommit).toBeUndefined();
      expect(retried.pipeline?.completedStages.map((s) => s.stageId)).toEqual(["draft"]);
      expect(retried.pipeline?.currentStageIndex).toBe(1);
    } finally {
      rig.store.close();
    }
  });
});
