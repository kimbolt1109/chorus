import { describe, expect, it } from "vitest";

import { nextTeamActions } from "./scheduler.js";
import { crampedTasks, sessionsWanted } from "./slotShortage.js";
import {
  AGY,
  OPUS,
  schedulerInput,
  SOL,
  teamTask,
  type SchedulerOverrides,
} from "./team.fixtures.js";

const pair = teamTask("pair", "ready", { planned: { area: ["a"], topology: "best_of_n", n: 2 } });
const three = teamTask("three", "ready", { planned: { area: ["b"], topology: "best_of_n", n: 3 } });
const solo = teamTask("solo", "ready", { planned: { area: ["c"] } });
const short = (slotLimit: number, active: SchedulerOverrides["active"] = {}) => ({
  options: { maxParallel: 3 },
  slotLimit,
  active,
});

describe("sessionsWanted", () => {
  it("counts what waits for memory: two attempts beside one free slot", () => {
    const input = schedulerInput([pair], short(2, { workers: { [AGY]: 1 } }));
    expect(nextTeamActions(input)).toEqual([]);
    expect(sessionsWanted(input)).toBe(2);
  });

  it("counts every attempt of a task that would have to run them one by one", () => {
    expect(sessionsWanted(schedulerInput([pair], short(1)))).toBe(2);
  });

  it("counts the reviewers of a round that waits, and a fix", () => {
    const worked = { assignee: OPUS, reviewRound: 0 };
    const review = teamTask("review", "awaiting_review", worked);
    const busy = { workers: { [AGY]: 1 } };
    expect(sessionsWanted(schedulerInput([review], short(1, busy)))).toBe(2);
    const seated = { round: 1, seats: [{ ref: SOL, independent: true, seated: false }] };
    const late = teamTask("late", "in_review", { ...worked, reviewRound: 1, reviewPanel: seated });
    expect(sessionsWanted(schedulerInput([late], short(1, busy)))).toBe(1);
  });

  it("counts nothing for work that waits for something else", () => {
    const working = teamTask("working", "running", { planned: { area: ["a"] } });
    const input = schedulerInput([working, pair], short(1, { workers: { [AGY]: 1 } }));
    expect(sessionsWanted(input)).toBe(0);
  });
});

describe("crampedTasks", () => {
  const crampedIn = (input: ReturnType<typeof schedulerInput>) => [
    ...crampedTasks(input, nextTeamActions(input)),
  ];

  it("names a task whose attempts would run one by one, or fewer of them", () => {
    expect(crampedIn(schedulerInput([pair, solo], short(1)))).toEqual(["pair"]);
    expect(crampedIn(schedulerInput([three], short(2)))).toEqual(["three"]);
  });

  it("names none that gets what it wants, that only waits, or that the run's own limit holds", () => {
    expect(crampedIn(schedulerInput([solo], short(1)))).toEqual([]);
    expect(crampedIn(schedulerInput([pair], short(2)))).toEqual([]);
    expect(crampedIn(schedulerInput([pair], short(2, { workers: { [AGY]: 1 } })))).toEqual([]);
    const small = { options: { maxParallel: 2 }, slotLimit: 2 };
    expect(crampedIn(schedulerInput([three], small))).toEqual([]);
  });
});
