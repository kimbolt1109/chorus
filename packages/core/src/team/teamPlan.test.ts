import { describe, expect, it } from "vitest";

import { validateTeamPlan, type PlannedTask, type TeamPlan } from "./teamPlan.js";

function planned(id: string, dependsOn: string[] = []): PlannedTask {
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
});
