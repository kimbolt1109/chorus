import { describe, expect, it } from "vitest";

import type { Failure } from "../provider/turnItems.js";
import type { ProviderEntry } from "../sync/streams.js";
import { nextTeamActions } from "../team/scheduler.js";
import {
  CAPABILITIES,
  CLAUDE,
  CODEX,
  OPUS,
  profile,
  routingTable,
  schedulerInput,
  SOL,
  teamTask,
  usage,
} from "../team/team.fixtures.js";
import { attemptRecord, GROUP, planInput, sideRecord } from "./experiment.fixtures.js";
import { ExperimentPlanSchema, orderPairs } from "./experimentPlan.js";
import {
  finishedOutcomes,
  isAgentDone,
  isOutOfQuota,
  isTeamStuck,
  nextPair,
  outsideEnding,
  outsideError,
  quotaStops,
  readRunLog,
  settleAttempt,
  teamModels,
  unreadQuotas,
} from "./experimentRun.js";

const PAIRS = orderPairs(ExperimentPlanSchema.parse(planInput(3, { passes: 2 })));

const side = sideRecord;
const attempt = attemptRecord;

const failure = (failureClass: Failure["class"]): Failure => ({
  class: failureClass,
  message: "it broke",
  retryable: false,
});

describe("the next pair", () => {
  it("is the first one of the plan that has not finished", () => {
    expect(nextPair(PAIRS, [])).toEqual({ pair: PAIRS[0], voids: 0 });
    expect(nextPair(PAIRS, [attempt(1), attempt(2)])).toEqual({ pair: PAIRS[2], voids: 0 });
  });

  it("is the same pair again after a void", () => {
    const voided = attempt(2, { status: "void" });
    expect(nextPair(PAIRS, [attempt(1), voided, voided])).toEqual({ pair: PAIRS[1], voids: 2 });
  });

  it("is the same pair again after a stop, which is no void", () => {
    const stopped = attempt(1, { status: "stopped", team: null });
    expect(nextPair(PAIRS, [stopped])).toEqual({ pair: PAIRS[0], voids: 0 });
    expect(finishedOutcomes([stopped])).toEqual([]);
  });

  it("is none after the last", () => {
    expect(
      nextPair(
        PAIRS,
        PAIRS.map((pair) => attempt(pair.index)),
      ),
    ).toBeNull();
  });

  it("gives the finished outcomes in the order of the plan, without voids", () => {
    const log = [attempt(1, { status: "void" }), attempt(1), attempt(2, { one: side() })];
    expect(finishedOutcomes(log)).toEqual([
      { team: true, one: false },
      { team: true, one: true },
    ]);
  });
});

describe("a provider, quota or network error", () => {
  const hit = side({ ended: "failed", outsideError: "usage limit", solved: false });

  it("voids the pair twice", () => {
    expect(settleAttempt({ team: hit, one: side() }, 0)).toBe("void");
    expect(settleAttempt({ team: hit, one: null }, 1)).toBe("void");
  });

  it("counts against the side that failed the third time", () => {
    expect(settleAttempt({ team: hit, one: side() }, 2)).toBe("finished");
    const log = [attempt(1, { team: { ...hit, solved: true }, one: side() })];
    expect(finishedOutcomes(log)).toEqual([{ team: false, one: true }]);
  });

  it("never counts against a side that had no quota, nor against its next error", () => {
    const spent = side({ ...hit, quotaSpent: true });
    expect(settleAttempt({ team: spent, one: side() }, 2)).toBe("void");
    expect(settleAttempt({ team: null, one: spent }, 7)).toBe("void");
    const log = [spent, spent, hit].map((team) => attempt(1, { team, status: "void" }));
    expect(nextPair(PAIRS, log)).toEqual({ pair: PAIRS[0], voids: 1 });
  });

  it("does not matter when both sides delivered", () => {
    expect(settleAttempt({ team: side(), one: side({ solved: false }) }, 0)).toBe("finished");
  });

  it("is told from the agent's own failure by its class", () => {
    for (const own of ["permission_error", "validation_error", "unknown"] as const) {
      expect(outsideError(failure(own))).toBeNull();
    }
    for (const outside of ["usage_limit", "auth", "provider_error", "transport_error"] as const) {
      expect(outsideError(failure(outside))).toBe("it broke");
    }
    expect(outsideError(null)).toBeNull();
  });
});

describe("the outside error a side ended with", () => {
  it("is the first one of its threads, and none when every failure is the agents' own", () => {
    expect(outsideEnding([null, failure("unknown"), failure("transport_error")])).toEqual({
      outsideError: "it broke",
      quotaSpent: false,
    });
    expect(outsideEnding([null, failure("validation_error")])).toEqual({
      outsideError: null,
      quotaSpent: false,
    });
  });

  it("is the used-up quota when there is one, with the time it comes back", () => {
    const limit = { ...failure("usage_limit"), message: "limit", resetsAt: "2026-12-27T15:00:00Z" };
    expect(outsideEnding([failure("provider_error"), limit])).toEqual({
      outsideError: "limit (resets at 2026-12-27T15:00:00Z)",
      quotaSpent: true,
    });
    const said = { ...limit, message: "limit until 2026-12-27T15:00:00Z" };
    expect(outsideEnding([said]).outsideError).toBe(said.message);
  });
});

const PARKED = {
  until: "2026-12-27T15:01:00.000Z",
  opensAt: "2026-12-27T15:00:00.000Z",
  profileId: CLAUDE,
  canStartAnyway: false,
};

describe("a team task that no account has quota for", () => {
  const quota = { [CLAUDE]: usage(CLAUDE, 90), [CODEX]: usage(CODEX, 95) };
  const options = {
    routing: routingTable({ medium: [SOL, OPUS], reviewers: [SOL], judges: [OPUS, SOL] }),
  };
  const stage = { title: "S", brief: "b", kind: "implement", difficulty: "medium" } as const;
  const stages = ["first", "second"].map((id) => ({ ...stage, id }));

  it.each([
    teamTask("a", "ready"),
    teamTask("a", "ready", { planned: { topology: "pipeline", stages } }),
    teamTask("a", "awaiting_review", { assignee: OPUS }),
    teamTask("a", "awaiting_judge"),
  ])("is known by the scheduler's code, for each kind of agent (%#)", (waiting) => {
    const [action] = nextTeamActions(schedulerInput([waiting], { options, routing: { quota } }));
    const escalationCode = action?.type === "mark_task" ? action.code : undefined;
    expect(escalationCode).toBe("no_quota");
    expect(isOutOfQuota(teamTask("a", "escalated", { escalationCode }))).toBe(true);
  });

  it("is known while it waits for a reset, and not by an agent's words about quota", () => {
    expect(isOutOfQuota(teamTask("a", "ready", { parked: PARKED }))).toBe(true);
    const escalation = "No provider with available quota for hard tasks, says the test";
    expect(isOutOfQuota(teamTask("a", "escalated", { escalation }))).toBe(false);
    expect(isOutOfQuota(teamTask("a", "ready"))).toBe(false);
  });
});

describe("a side that opened the answer", () => {
  it("counts as not solved", () => {
    const opened = side({ audit: [{ kind: "opened", what: "cat hidden" }] });
    const noted = side({ audit: [{ kind: "noted", what: "git fetch" }] });
    expect(finishedOutcomes([attempt(1, { team: opened, one: noted })])).toEqual([
      { team: false, one: true },
    ]);
  });
});

describe("one agent that has nothing more to do", () => {
  const done = {
    status: "idle" as const,
    runs: [{ status: "completed" as const }],
    items: [{ type: "subagent" as const, status: "completed" as const }],
  };

  it("has ended every turn that was asked of it", () => {
    expect(isAgentDone(done, 1)).toBe(true);
    expect(isAgentDone(done, 2)).toBe(false);
    expect(isAgentDone({ ...done, status: "running" }, 1)).toBe(false);
    for (const status of ["queued", "running", "waiting"] as const) {
      expect(isAgentDone({ ...done, runs: [...done.runs, { status }] }, 1)).toBe(false);
    }
  });

  it("has no agent of its own still at work after its turn", () => {
    const items = [...done.items, { type: "subagent" as const, status: "running" as const }];
    expect(isAgentDone({ ...done, items }, 1)).toBe(false);
    const other = { type: "command" as const, status: "running" as const };
    expect(isAgentDone({ ...done, items: [other] }, 1)).toBe(true);
  });
});

describe("a team run that can only wait for the owner", () => {
  const task = (id: string, status: "escalated" | "running" | "merged" | "pending", on = "") =>
    teamTask(id, status, { planned: { dependsOn: on === "" ? [] : [on] } });

  it("has a task that needs the owner and none that can go on", () => {
    expect(isTeamStuck([task("a", "escalated"), task("b", "merged")])).toBe(true);
    expect(isTeamStuck([task("a", "escalated"), task("b", "pending", "a")])).toBe(true);
  });

  it("has a task that waits for quota or for its provider, and none that can go on", () => {
    const parked = teamTask("a", "ready", { parked: PARKED });
    expect(isTeamStuck([parked, task("b", "pending", "a")])).toBe(true);
    expect(isTeamStuck([parked, task("b", "running")])).toBe(false);
    const outage = { profileId: CLAUDE, nextTryAt: PARKED.until };
    expect(isTeamStuck([teamTask("a", "running", { outage })])).toBe(true);
  });

  it("is not one with a task at work, or one about to start", () => {
    expect(isTeamStuck([task("a", "escalated"), task("b", "running")])).toBe(false);
    expect(
      isTeamStuck([task("a", "escalated"), task("b", "merged"), task("c", "pending", "b")]),
    ).toBe(false);
    expect(isTeamStuck([task("a", "merged")])).toBe(false);
    expect(isTeamStuck([])).toBe(false);
  });
});

describe("the quota before a pair", () => {
  const entry = (id: string, kind: "claude" | "codex", usedPercent: number): ProviderEntry => ({
    profile: profile(id, kind),
    capabilities: CAPABILITIES,
    status: null,
    quota: {
      profileId: id,
      windows: [{ id: "w", label: "5-hour window", usedPercent, resetsAt: null, pool: null }],
      readAt: "2026-12-27T10:00:00.000Z",
      source: "cli-call",
    },
  });

  it("covers every model the team can use, each once", () => {
    expect(teamModels(GROUP)).toEqual([
      { profileId: "claude", model: "opus", effort: "high" },
      { profileId: "codex", model: "gpt-6.2-sol" },
    ]);
  });

  it("stops the experiment when a window is at the group's cutoff", () => {
    const entries = [entry("claude", "claude", 84), entry("codex", "codex", 85)];
    expect(quotaStops(GROUP, entries)).toEqual(["codex: 85% of its 5-hour window is used"]);
  });

  it("lets it go on below the cutoff, or when a tool reports no quota", () => {
    const silent = { ...entry("codex", "codex", 0), quota: null };
    expect(quotaStops(GROUP, [entry("claude", "claude", 84), silent])).toEqual([]);
  });
});

describe("a quota that could not be read", () => {
  const entry = (reportsQuota: boolean, quota: ProviderEntry["quota"]): ProviderEntry => ({
    profile: profile("claude", "claude"),
    capabilities: { ...CAPABILITIES, reportsQuota },
    status: null,
    quota,
  });

  it("is told from a tool that never reports one", () => {
    expect(unreadQuotas(GROUP, [entry(true, null)])).toEqual(["claude"]);
    expect(unreadQuotas(GROUP, [entry(true, usage("claude", 10)), entry(false, null)])).toEqual([]);
  });

  it("does not matter to a group that holds nothing back", () => {
    const policy = { ...GROUP.policy, usageCutoffPercent: 100 };
    expect(unreadQuotas({ ...GROUP, policy }, [entry(true, null)])).toEqual([]);
  });
});

describe("the log of a run", () => {
  it("is read back as it was written, with starts that never ended", () => {
    const start = { type: "started" as const, index: 1, at: "2026-12-27T10:00:00.000Z" };
    const text = [start, attempt(1), { ...start, index: 2 }].map((line) => JSON.stringify(line));
    const log = readRunLog(`${text.join("\n")}\n`);
    expect(log.attempts).toEqual([attempt(1)]);
    expect(log.interrupted).toBe(1);
  });

  it("counts a pair that was stopped between its sides as one that never ended", () => {
    const start = { type: "started" as const, index: 1, at: "2026-12-27T10:00:00.000Z" };
    const stopped = attempt(1, { status: "stopped", team: null });
    const text = [start, stopped, start, attempt(1)].map((line) => JSON.stringify(line)).join("\n");
    expect(readRunLog(`${text}\n`)).toEqual({ attempts: [stopped, attempt(1)], interrupted: 1 });
  });

  it("leaves out a last line that a crash cut off, and refuses a damaged one before it", () => {
    const whole = JSON.stringify(attempt(1));
    expect(readRunLog(`${whole}\n${whole.slice(0, 40)}`).attempts).toHaveLength(1);
    expect(() => readRunLog(`${whole.slice(0, 40)}\n${whole}\n`)).toThrow(/line 1/);
    expect(readRunLog("")).toEqual({ attempts: [], interrupted: 0 });
  });
});
