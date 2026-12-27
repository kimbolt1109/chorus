import { describe, expect, it } from "vitest";

import { validateTeamPlan, type PlannedTask, type TeamPlan } from "./teamPlan.js";
import { TeamTaskSchema } from "./teamModel.js";

function planned(
  id: string,
  dependsOn: string[] = [],
  overrides: Partial<PlannedTask> = {},
): PlannedTask {
  return {
    id,
    title: `Task ${id}`,
    brief: `Implement ${id}`,
    dependsOn,
    area: [`src/${id}.ts`],
    kind: "implement",
    difficulty: "medium",
    topology: "solo",
    acceptance: [`${id} works`],
    ...overrides,
  };
}

function makePlan(tasks: PlannedTask[]): TeamPlan {
  return { summary: "Plan", tasks, risks: [] };
}

describe("validateTeamPlan", () => {
  it("accepts a valid DAG", () => {
    const plan = makePlan([planned("a"), planned("b", ["a"]), planned("c", ["a", "b"])]);
    expect(validateTeamPlan(plan)).toEqual({ ok: true });
  });

  it("rejects duplicate task ids", () => {
    const result = validateTeamPlan(makePlan([planned("a"), planned("a")]));
    expect(result).toEqual({ ok: false, reason: 'duplicate task id "a"' });
  });

  it("rejects unknown dependsOn ids", () => {
    const result = validateTeamPlan(makePlan([planned("a", ["ghost"])]));
    expect(result).toEqual({ ok: false, reason: 'task "a" depends on unknown task "ghost"' });
  });

  it("rejects self-dependencies", () => {
    const result = validateTeamPlan(makePlan([planned("a", ["a"])]));
    expect(result).toEqual({ ok: false, reason: 'task "a" depends on itself' });
  });

  it("rejects multi-node dependency cycles", () => {
    const result = validateTeamPlan(
      makePlan([planned("a", ["c"]), planned("b", ["a"]), planned("c", ["b"])]),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain("dependency cycle");
  });

  it("names every problem of a plan at once", () => {
    const plan = makePlan([
      planned("a", ["ghost", "c"]),
      planned("b"),
      planned("b", ["b"]),
      planned("c", ["a"]),
      planned("d", ["ghost"], { topology: "pipeline" }),
    ]);
    expect(validateTeamPlan(plan)).toEqual({
      ok: false,
      reason: [
        'duplicate task id "b"',
        'task "a" depends on unknown task "ghost"',
        'task "b" depends on itself',
        'pipeline task "d" must define at least 2 stages',
        'task "d" depends on unknown task "ghost"',
        "dependency cycle: a -> c -> a",
      ].join("; "),
    });
  });

  it("gives one line for each of two separate cycles", () => {
    const plan = makePlan([
      planned("a", ["b"]),
      planned("b", ["a"]),
      planned("c", ["d", "a"]),
      planned("d", ["c"]),
    ]);
    const result = validateTeamPlan(plan);
    expect(result).toEqual({
      ok: false,
      reason: "dependency cycle: a -> b -> a; dependency cycle: c -> d -> c",
    });
  });

  it("counts the rest when there are more than eight problems", () => {
    const plan = makePlan([
      planned(
        "a",
        Array.from({ length: 11 }, (_, i) => `ghost-${i}`),
      ),
    ]);
    const result = validateTeamPlan(plan);
    expect(result).toMatchObject({ reason: expect.stringMatching(/"ghost-7"; 3 more$/) });
  });

  describe("pipeline topology", () => {
    function staged(...ids: string[]): PlannedTask {
      return planned("staged", [], {
        topology: "pipeline",
        stages: ids.map((stageId) => ({
          id: stageId,
          title: `Stage ${stageId}`,
          brief: `Do ${stageId}`,
          kind: "implement",
          difficulty: "medium",
        })),
      });
    }

    it("accepts a pipeline with 2 to 6 uniquely named stages", () => {
      expect(validateTeamPlan(makePlan([staged("draft", "polish")]))).toEqual({ ok: true });
      const six = Array.from({ length: 6 }, (_, index) => ({
        id: `s${index}`,
        title: `Stage ${index}`,
        brief: `Do stage ${index}`,
        kind: "implement" as const,
        difficulty: "easy" as const,
      }));
      expect(
        validateTeamPlan(makePlan([planned("six", [], { topology: "pipeline", stages: six })])),
      ).toEqual({ ok: true });
    });

    it("rejects a pipeline with fewer than 2 stages", () => {
      expect(validateTeamPlan(makePlan([staged("only")]))).toEqual({
        ok: false,
        reason: 'pipeline task "staged" must define at least 2 stages',
      });
    });

    it("rejects a pipeline task that omits the stages list", () => {
      expect(validateTeamPlan(makePlan([planned("bare", [], { topology: "pipeline" })]))).toEqual({
        ok: false,
        reason: 'pipeline task "bare" must define at least 2 stages',
      });
    });

    it("rejects duplicate stage ids within one pipeline task", () => {
      expect(validateTeamPlan(makePlan([staged("draft", "draft")]))).toEqual({
        ok: false,
        reason: 'pipeline task "staged" has duplicate stage id "draft"',
      });
    });

    it("ignores stages on a task with another topology", () => {
      const withStages = planned("a", [], {
        topology: "solo",
        stages: [
          { id: "one", title: "One", brief: "Do one", kind: "research", difficulty: "easy" },
          { id: "two", title: "Two", brief: "Do two", kind: "implement", difficulty: "easy" },
        ],
      });
      expect(validateTeamPlan(makePlan([withStages]))).toEqual({ ok: true });
    });
  });
});

describe("TeamTaskSchema", () => {
  it("decodes a legacy task JSON that has no pipeline field", () => {
    const legacy = {
      runId: "run-1",
      id: "task-1",
      planned: planned("task-1"),
      status: "running",
      assignee: null,
      workerThreadIds: [],
      activeThreadId: null,
      branch: null,
      attempts: 1,
      reviewRound: 0,
      result: null,
      verdicts: [],
      escalation: null,
      updatedAt: "2026-12-06T00:00:00.000Z",
    };
    const decoded = TeamTaskSchema.parse(legacy);
    expect(decoded.pipeline).toBeUndefined();
    expect(decoded.id).toBe("task-1");
  });

  it("keeps a pipeline progress record when one is stored", () => {
    const decoded = TeamTaskSchema.parse({
      runId: "run-1",
      id: "task-1",
      planned: planned("task-1", [], { topology: "pipeline" }),
      status: "ready",
      assignee: null,
      workerThreadIds: [],
      activeThreadId: null,
      branch: null,
      attempts: 0,
      reviewRound: 0,
      result: null,
      verdicts: [],
      escalation: null,
      pipeline: {
        currentStageIndex: 1,
        completedStages: [],
        worktreePath: "/work/task-1",
        baseRef: "abc123",
      },
      updatedAt: "2026-12-06T00:00:00.000Z",
    });
    expect(decoded.pipeline?.currentStageIndex).toBe(1);
  });
});
