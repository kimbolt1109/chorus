import { describe, expect, it } from "vitest";

import { planInput } from "./experiment.fixtures.js";
import {
  describePlan,
  ExperimentPlanSchema,
  orderPairs,
  planFingerprint,
  plannedPairCount,
  stopRuleFor,
} from "./experimentPlan.js";

const plan = (tasks: number, overrides: object = {}) =>
  ExperimentPlanSchema.parse(planInput(tasks, overrides));

describe("the size of an experiment", () => {
  it("is 80 pairs in up to 4 passes unless the plan says less", () => {
    expect(plannedPairCount(plan(20))).toBe(80);
    expect(plannedPairCount(plan(40))).toBe(80);
    expect(plannedPairCount(plan(20, { passes: 2 }))).toBe(40);
    expect(plannedPairCount(plan(20, { pairs: 50 }))).toBe(50);
    expect(plannedPairCount(plan(3, { passes: 1 }))).toBe(3);
  });

  it("uses the fixed rule for 60 pairs or fewer and the open-ended rule above", () => {
    expect(stopRuleFor(plan(20, { passes: 3 }))).toEqual({
      kind: "fixed",
      maxPairs: 60,
      giveUp: "not_ahead",
    });
    expect(stopRuleFor(plan(20))).toEqual({
      kind: "open_ended",
      maxPairs: 80,
      giveUp: "not_ahead",
    });
    expect(stopRuleFor(plan(20, { giveUp: "level" })).giveUp).toBe("level");
  });

  it("refuses to give up only while level in a small plan, whose rule cannot do that", () => {
    const parse = (tasks: number) =>
      ExperimentPlanSchema.safeParse(planInput(tasks, { giveUp: "level" }));
    expect(parse(16).success).toBe(true);
    const small = parse(15);
    expect(small.error?.issues).toMatchObject([
      { path: ["giveUp"], message: expect.stringContaining("more than 60 pairs") as string },
    ]);
  });

  it("refuses more than 4 passes and two tasks with one name", () => {
    expect(ExperimentPlanSchema.safeParse(planInput(20, { passes: 5 })).success).toBe(false);
    const [task] = planInput(1).tasks;
    expect(ExperimentPlanSchema.safeParse(planInput(1, { tasks: [task, task] })).success).toBe(
      false,
    );
  });

  it("refuses a hidden file outside the project and a revision that git would read as an option", () => {
    const withTask = (change: object) => {
      const [task] = planInput(1).tasks;
      return ExperimentPlanSchema.safeParse(planInput(1, { tasks: [{ ...task, ...change }] }));
    };
    expect(withTask({}).success).toBe(true);
    for (const path of ["../x", "a/../../x", "/etc/x", "C:/x", "a\\b", ".git/config"]) {
      expect(withTask({ hiddenFiles: [path] }).success).toBe(false);
    }
    expect(withTask({ base: "--output=x" }).success).toBe(false);
  });

  it("refuses a key it does not know, so that a misspelt setting is not silently left out", () => {
    expect(ExperimentPlanSchema.safeParse(planInput(1, { minutesPerSides: 5 })).success).toBe(
      false,
    );
  });
});

describe("the order of the pairs", () => {
  it("is the same for the same seed and different for another", () => {
    expect(orderPairs(plan(20))).toEqual(orderPairs(plan(20)));
    expect(orderPairs(plan(20))).not.toEqual(orderPairs(plan(20, { seed: "other" })));
  });

  it("does not depend on the order in which the tasks are written down", () => {
    const written = planInput(20);
    const turned = { ...written, tasks: [...written.tasks].reverse() };
    expect(orderPairs(ExperimentPlanSchema.parse(turned))).toEqual(orderPairs(plan(20)));
  });

  it("has every task once in each pass and finishes a pass before the next", () => {
    const pairs = orderPairs(plan(20));
    expect(pairs.map((pair) => pair.index)).toEqual(pairs.map((_, position) => position + 1));
    for (let pass = 1; pass <= 4; pass += 1) {
      const own = pairs.slice((pass - 1) * 20, pass * 20);
      expect(own.every((pair) => pair.pass === pass)).toBe(true);
      expect(new Set(own.map((pair) => pair.taskId)).size).toBe(20);
    }
  });

  it("lets each side go first in half of every pass, within one when the tasks are odd", () => {
    for (const tasks of [20, 21]) {
      const pairs = orderPairs(plan(tasks, { passes: 3 }));
      for (let pass = 1; pass <= 3; pass += 1) {
        const own = pairs.filter((pair) => pair.pass === pass);
        const teamFirst = own.filter((pair) => pair.first === "team").length;
        expect(teamFirst).toBe(Math.floor(tasks / 2));
      }
    }
  });

  it("does not repeat the same side first for a task in every pass", () => {
    const pairs = orderPairs(plan(20));
    const alwaysTeam = pairs
      .filter((pair) => pair.pass === 1)
      .filter(({ taskId }) =>
        pairs.every((pair) => pair.taskId !== taskId || pair.first === "team"),
      );
    expect(alwaysTeam.length).toBeLessThan(10);
  });
});

describe("the text that is hashed to lock a plan", () => {
  it("ignores layout and left-out defaults, and changes with any setting", () => {
    const written = planInput(3);
    const { tasks, ...rest } = written;
    const spelledOut = { tasks, passes: 4, ...rest };
    const text = planFingerprint(ExperimentPlanSchema.parse(written));
    expect(planFingerprint(ExperimentPlanSchema.parse(spelledOut))).toBe(text);
    expect(planFingerprint(plan(3, { passes: 3 }))).not.toBe(text);
    expect(planFingerprint(plan(4))).not.toBe(text);
  });
});

describe("what the owner reads before a run", () => {
  it("says how many pairs and agent runs there are and whose quota they use", () => {
    const text = describePlan(plan(20)).join("\n");
    expect(text).toContain("At most 80 pairs");
    expect(text).toContain("80 runs of one agent and 80 team runs");
    expect(text).toContain("your own quota");
    expect(text).toContain("about 400 runs of one agent");
  });

  it("says what a plan of 80 pairs can and cannot show", () => {
    const text = describePlan(plan(20)).join("\n");
    expect(text).toContain("can show a gain of about 20 points");
    expect(text).toContain("usually miss a gain of 10 points (found about 3 times in 10)");
    expect(text).toContain("cannot show 5 points");
    expect(text).not.toContain("Only 20 different tasks");
  });

  it("warns that a small plan answers little", () => {
    const text = describePlan(plan(12, { passes: 2 })).join("\n");
    expect(text).toContain("How often it finds a gain of 20 points: about 4 times in 10.");
    expect(text).toContain("Only 12 different tasks");
    expect(describePlan(plan(3, { passes: 1 })).join("\n")).toContain("20 points: almost never.");
  });

  it("counts only the pairs that are left when a run goes on", () => {
    const text = describePlan(plan(20), { finishedPairs: 30, costFactor: 2 }).join("\n");
    expect(text).toContain("At most 50 more pairs");
    expect(text).toContain("about 150 runs of one agent");
  });
});
