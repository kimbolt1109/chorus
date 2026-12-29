import { describe, expect, it } from "vitest";

import {
  AGY,
  CLAUDE,
  CODEX,
  GEMINI,
  modelRef,
  OPUS,
  routingContext,
  schedulerInput,
  SOL,
  teamTask,
  usage,
} from "../team.fixtures.js";
import { pickPanel, reviewerPrefs, seatWaitingReviewers } from "./reviewPanel.js";
import { createSessionBudget } from "./sessionBudget.js";

const TERRA = modelRef(CODEX, "terra");
const seat = (ref: typeof SOL) => ({ ref, independent: true });

describe("reviewerPrefs", () => {
  const all = [SOL, GEMINI, OPUS];

  it("leaves out providers that wrote part of the branch while another can review", () => {
    const task = teamTask("a", "awaiting_review", { branchAuthors: [CODEX] });
    const { prefs, wrote } = reviewerPrefs(OPUS, task, all, routingContext());
    expect(prefs).toEqual([GEMINI, OPUS]);
    expect([wrote(SOL), wrote(GEMINI)]).toEqual([true, false]);
  });

  it("uses the whole list when nobody else can ever review", () => {
    const task = teamTask("a", "awaiting_review", { branchAuthors: [CODEX] });
    const ctx = routingContext({ quota: { [AGY]: usage(AGY, 100) } });
    expect(reviewerPrefs(OPUS, task, all, ctx).prefs).toEqual(all);
  });
});

describe("pickPanel", () => {
  it("takes those that can start now first, then those whose account is busy", () => {
    const ctx = routingContext({ activeSessions: { [CODEX]: 2 } });
    expect(pickPanel(OPUS, [SOL, GEMINI], 2, ctx)).toEqual({
      ready: [seat(GEMINI)],
      waiting: [seat(SOL)],
    });
  });

  it("lets a second model of one account wait when the account has room for one session", () => {
    const ctx = routingContext({ activeSessions: { [CODEX]: 1 } });
    expect(pickPanel(OPUS, [SOL, TERRA], 2, ctx)).toEqual({
      ready: [seat(SOL)],
      waiting: [seat(TERRA)],
    });
  });

  it("never asks a model twice, the worker's own provider, or an account without quota", () => {
    const ctx = routingContext({ quota: { [AGY]: usage(AGY, 100) } });
    const { ready, waiting } = pickPanel(OPUS, [SOL, SOL, OPUS, GEMINI], 3, ctx);
    expect([...ready, ...waiting]).toEqual([seat(SOL)]);
  });
});

describe("seatWaitingReviewers", () => {
  const task = teamTask("a", "in_review", {
    assignee: OPUS,
    reviewRound: 1,
    reviewPanel: {
      round: 1,
      seats: [
        { ...seat(SOL), seated: true },
        { ...seat(GEMINI), seated: false },
      ],
    },
  });

  it("reserves a slot and a session for whom it seats", () => {
    const input = schedulerInput([task], { active: { reviewers: { [CODEX]: 1 } } });
    const budget = createSessionBudget(input, [task]);
    expect(seatWaitingReviewers(task, input.run, budget)).toEqual({
      type: "seat_reviewers",
      taskId: "a",
      reviewers: [seat(GEMINI)],
      waiting: [],
    });
    expect(budget.freeSlots).toBe(2);
    expect(budget.routing.activeSessions[AGY]).toBe(1);
  });

  it("returns null when nobody waits, and when the one who waits has to go on waiting", () => {
    const busy = schedulerInput([task], { routing: { activeSessions: { [AGY]: 2 } } });
    expect(seatWaitingReviewers(task, busy.run, createSessionBudget(busy, [task]))).toBeNull();

    const rest = { ...task, reviewPanel: undefined };
    const input = schedulerInput([rest], { active: { workers: { [CLAUDE]: 1 } } });
    expect(seatWaitingReviewers(rest, input.run, createSessionBudget(input, [rest]))).toBeNull();
  });
});
