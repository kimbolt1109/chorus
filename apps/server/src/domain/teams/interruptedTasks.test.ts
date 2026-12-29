import { noChangeVerdict, type PipelineStageRecord, type ReviewVerdict } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { aProviderEntry, aTeamTask } from "@tests/support/entities.js";

import { afterRestart, restartsAtRound, type RestartContext } from "./interruptedTasks.js";
import { buildRoutingContext } from "./teamPersistence.js";

const AT = "2026-01-01T00:00:00.000Z";
const WORKER = { profileId: "worker", model: "model-a" };
const REVIEWER = { profileId: "other-account", model: "model-b" };

function context(over: Partial<RestartContext> = {}): RestartContext {
  const routing = buildRoutingContext({
    entries: [aProviderEntry(WORKER.profileId)],
    now: 0,
    options: { usageCutoffPercent: 90 },
  });
  return { reviewersPerTask: 1, routing, reviewStands: false, ...over };
}

function verdict(round: number): ReviewVerdict {
  return {
    id: `review-${round}`,
    taskId: "task-1",
    round,
    reviewer: REVIEWER,
    threadId: "review-thread",
    independent: true,
    at: AT,
    decision: "pass",
    score: 100,
    summary: "Looks right",
    issues: [],
  };
}

function stageRecord(stageId: string, threadId: string): PipelineStageRecord {
  return {
    stageId,
    title: stageId,
    threadId,
    assignee: WORKER,
    result: { summary: "Done", filesChanged: [], checks: [], openQuestions: [] },
    completedAt: AT,
  };
}

const stage = (id: string) => ({
  id,
  title: id,
  brief: `Do ${id}`,
  kind: "implement" as const,
  difficulty: "easy" as const,
  acceptance: [],
});
const PIPELINE = {
  ...aTeamTask().planned,
  topology: "pipeline" as const,
  stages: [stage("draft"), stage("polish")],
};

describe("a task that no turn was running for", () => {
  it("is left as it is", () => {
    for (const status of ["pending", "ready", "awaiting_review", "merged", "escalated"] as const) {
      expect(afterRestart(aTeamTask({ status }), context())).toBeNull();
    }
  });

  it("is reviewed again when the worker's own provider did the review", () => {
    const secondAccount = aProviderEntry(REVIEWER.profileId);
    const capabilities = { ...secondAccount.capabilities, permissionModes: ["plan" as const] };
    const entries = [aProviderEntry(WORKER.profileId), { ...secondAccount, capabilities }];
    const task = aTeamTask({
      status: "merging",
      assignee: WORKER,
      reviewRound: 1,
      verdicts: [verdict(1)],
    });

    const next = afterRestart(
      task,
      context({
        routing: buildRoutingContext({ entries, now: 0, options: { usageCutoffPercent: 90 } }),
      }),
    );

    expect(next).toMatchObject({ status: "awaiting_review", verdicts: task.verdicts });
  });

  it("is not reviewed again when its round only found that nothing changed", () => {
    const none = noChangeVerdict({
      id: "none",
      taskId: "task-1",
      round: 1,
      threadId: "worker-thread",
      at: AT,
    });
    const task = aTeamTask({
      status: "reviewed",
      assignee: WORKER,
      reviewRound: 1,
      verdicts: [none],
    });

    expect(afterRestart(task, context())).toBeNull();
  });
});

describe("a task whose review was cut off", () => {
  const task = aTeamTask({
    status: "in_review",
    reviewRound: 2,
    verdicts: [verdict(1), verdict(2)],
  });

  it("keeps the verdicts that are in while the folder still holds what they judged", () => {
    expect(afterRestart(task, context({ reviewStands: true }))).toMatchObject({
      status: "awaiting_review",
      reviewRound: 1,
      verdicts: task.verdicts,
    });
  });

  it("drops the round's verdicts once the folder holds something else", () => {
    expect(afterRestart(task, context())).toMatchObject({
      status: "awaiting_review",
      reviewRound: 1,
      verdicts: [task.verdicts[0]],
    });
  });

  it("chooses its reviewers again, because nobody holds a seat any more", () => {
    const ref = { profileId: "codex-main", model: "gpt-5" };
    const reviewPanel = { round: 2, seats: [{ ref, independent: true, seated: true }] };
    const after = afterRestart({ ...task, reviewPanel }, context());
    expect(after).toMatchObject({ status: "awaiting_review", reviewPanel: undefined });
  });
});

describe("a task whose worker was cut off", () => {
  it("starts over, however often its reviewers had sent it back", () => {
    expect(afterRestart(aTeamTask({ status: "running", attempts: 4 }), context())).toBe(
      "start_over",
    );
    expect(afterRestart(aTeamTask({ status: "judging" }), context())).toBe("start_over");
    expect(afterRestart(aTeamTask({ status: "awaiting_judge" }), context())).toBe("start_over");
  });

  it("waits for the owner the third time in a row, with its folder still known", () => {
    const task = aTeamTask({ status: "running", restarts: 2, branch: "b", activeThreadId: "th-1" });

    expect(afterRestart(task, context())).toMatchObject({
      status: "escalated",
      escalation: expect.stringContaining("3 times"),
      branch: "b",
      activeThreadId: "th-1",
    });
  });

  it.each(["best_of_n", "debate"] as const)(
    "goes on with the fix of a finished %s, whose attempts are not made again",
    (topology) => {
      const planned = { ...aTeamTask().planned, topology };
      const task = aTeamTask({
        planned,
        status: "running",
        reviewRound: 1,
        activeThreadId: "winner",
        assignee: WORKER,
      });

      expect(afterRestart(task, context())).toMatchObject({
        status: "reviewed",
        restarts: 1,
        cutOffRound: 1,
        activeThreadId: "winner",
        assignee: WORKER,
      });
      expect(afterRestart({ ...task, reviewRound: 0 }, context())).toBe("start_over");
      expect(afterRestart({ ...task, activeThreadId: null }, context())).toBe("start_over");
      expect(afterRestart({ ...task, restarts: 2 }, context())).toMatchObject({
        status: "escalated",
        activeThreadId: "winner",
      });
    },
  );

  it("resumes the pipeline stage it was in", () => {
    const task = aTeamTask({
      planned: PIPELINE,
      status: "running",
      assignee: WORKER,
      activeThreadId: "th-2",
      attempts: 1,
      pipeline: {
        worktreePath: "/wt",
        baseRef: "abc",
        currentStageIndex: 1,
        completedStages: [stageRecord("draft", "th-1")],
      },
    });

    expect(afterRestart(task, context())).toMatchObject({
      status: "ready",
      restarts: 1,
      assignee: null,
      activeThreadId: null,
      pipeline: { currentStageIndex: 1, worktreePath: "/wt" },
    });
  });

  it("goes back to the last stage's thread when a pipeline was fixing review issues", () => {
    const task = aTeamTask({
      planned: PIPELINE,
      status: "running",
      assignee: WORKER,
      attempts: 5,
      reviewRound: 1,
      pipeline: {
        worktreePath: "/wt",
        baseRef: "abc",
        currentStageIndex: 2,
        completedStages: [stageRecord("draft", "th-1"), stageRecord("polish", "th-2")],
      },
    });

    expect(afterRestart(task, context())).toMatchObject({
      status: "reviewed",
      restarts: 1,
      activeThreadId: "th-2",
    });
    expect(afterRestart({ ...task, restarts: 2 }, context())).toMatchObject({
      status: "escalated",
      activeThreadId: "th-2",
      assignee: WORKER,
    });
  });
});

describe("the count of restarts when a review round opens", () => {
  const cleared = { restarts: undefined, cutOffRound: undefined };

  it("ends when the task came further than where it was cut off", () => {
    expect(restartsAtRound(aTeamTask({ restarts: 1 }), 1)).toEqual(cleared);
    expect(restartsAtRound(aTeamTask({ restarts: 1, cutOffRound: 1 }), 2)).toEqual(cleared);
  });

  it("goes on when only the same work was done again", () => {
    expect(restartsAtRound(aTeamTask({ restarts: 1, cutOffRound: 1 }), 1)).toEqual({});
  });
});
