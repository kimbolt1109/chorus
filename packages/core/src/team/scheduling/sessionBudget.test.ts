import { describe, expect, it } from "vitest";

import { AGY, CLAUDE, CODEX, modelRef, schedulerInput, teamTask } from "../team.fixtures.js";
import { createSessionBudget, isIdle, reserveSessions } from "./sessionBudget.js";

describe("createSessionBudget", () => {
  it("subtracts open workers, reviewers and judges from maxParallel", () => {
    const input = schedulerInput([], {
      options: { maxParallel: 5 },
      active: { workers: { [CLAUDE]: 1 }, reviewers: { [CODEX]: 1 }, judges: { [AGY]: 1 } },
    });
    expect(createSessionBudget(input, input.tasks).freeSlots).toBe(2);
  });

  it("spends no more slots than memory allows for now, and never more than the run's limit", () => {
    const freeSlots = (slotLimit: number) => {
      const input = schedulerInput([], {
        options: { maxParallel: 3 },
        active: { workers: { [CODEX]: 1 } },
        slotLimit,
      });
      return createSessionBudget(input, []).freeSlots;
    };
    expect([1, 2, 3, 8].map(freeSlots)).toEqual([0, 1, 2, 2]);
  });

  it("never reports negative free slots", () => {
    const input = schedulerInput([], {
      options: { maxParallel: 1 },
      active: { workers: { [CLAUDE]: 2 } },
    });
    expect(createSessionBudget(input, input.tasks).freeSlots).toBe(0);
  });

  it("holds the areas of tasks in flight until they are merged, not of those waiting or done", () => {
    const tasks = [
      teamTask("a", "running", { planned: { area: ["src/a"] } }),
      teamTask("b", "reviewed", { planned: { area: ["src/b"] } }),
      teamTask("c", "ready", { planned: { area: ["src/c"] } }),
      teamTask("d", "merged", { planned: { area: ["src/d"] } }),
      teamTask("e", "passed", { planned: { area: ["src/e"] } }),
      teamTask("f", "merging", { planned: { area: ["src/f"] } }),
    ];
    const input = schedulerInput(tasks);
    expect(createSessionBudget(input, tasks).heldAreas).toEqual([
      ["src/a"],
      ["src/b"],
      ["src/e"],
      ["src/f"],
    ]);
  });
});

describe("createSessionBudget review hold", () => {
  it("starts without a review round holding slots", () => {
    expect(createSessionBudget(schedulerInput([]), []).reviewWaitingForSlots).toBe(false);
  });
});

describe("reserveSessions", () => {
  it("spends a slot and a unit of profile capacity per session", () => {
    const input = schedulerInput([], { options: { maxParallel: 4 } });
    const budget = createSessionBudget(input, []);
    reserveSessions(budget, [modelRef(CLAUDE, "opus"), modelRef(CLAUDE, "sonnet")]);
    expect(budget.freeSlots).toBe(2);
    expect(budget.routing.activeSessions[CLAUDE]).toBe(2);
    expect(budget.sessionsInFlight).toBe(2);
  });

  it("does not change the routing context it was created from", () => {
    const input = schedulerInput([]);
    reserveSessions(createSessionBudget(input, []), [modelRef(CLAUDE, "opus")]);
    expect(input.routing.activeSessions[CLAUDE]).toBeUndefined();
  });
});

describe("isIdle", () => {
  it("returns true until a session is open or reserved", () => {
    const idle = createSessionBudget(schedulerInput([]), []);
    expect(isIdle(idle)).toBe(true);
    reserveSessions(idle, [modelRef(CODEX, "sol")]);
    expect(isIdle(idle)).toBe(false);
  });

  it("returns false when sessions were already open", () => {
    const input = schedulerInput([], { active: { judges: { [CLAUDE]: 1 } } });
    expect(isIdle(createSessionBudget(input, []))).toBe(false);
  });
});
