import type { Failure, TeamOptions } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { CheckCommandRunner } from "@/domain/teams/teamPorts.js";
import type { TeamTurnOutcome } from "@/domain/threads/threadPorts.js";
import { removeTempDirs } from "@tests/support/gitRepo.js";

import { ALPHA, result, WAIT_MS, write } from "./retryRig.js";
import {
  cleanupTeamHarnesses,
  createTeamHarness,
  defaultTeamOptions,
  fencedBlock,
} from "./teamHarness.js";

vi.setConfig({ testTimeout: 200_000 });

afterEach(async () => {
  await cleanupTeamHarnesses();
  removeTempDirs();
});

const LIMIT: Failure = {
  class: "usage_limit",
  message: "You've hit your usage limit",
  code: "rate_limit",
  retryable: false,
  resetsAt: "2026-12-28T18:00:00.000Z",
};
const PLAN = fencedBlock("chorus-plan", { summary: "One", risks: [], tasks: [ALPHA] });

const ended = (
  status: TeamTurnOutcome["status"],
  failure: Failure | null = null,
): TeamTurnOutcome => ({ runId: "r", status, finalText: "", failure, tokens: null });

async function failureOf(
  conductor: string | TeamTurnOutcome,
  options: Partial<TeamOptions> = {},
  checkRunner?: CheckCommandRunner,
): Promise<Failure | null> {
  const harness = createTeamHarness({
    ...(checkRunner === undefined ? {} : { checkRunner, checkCommand: "pnpm test" }),
    script: (turn) => {
      if (turn.thread.team?.role === "conductor") return conductor;
      if (turn.thread.team?.role === "fixer") return "Looked at it.";
      write(turn, "alpha.txt");
      return result();
    },
  });
  const run = await harness.service.create({
    projectId: harness.project.id,
    goal: "Ship alpha",
    options: defaultTeamOptions({ reviewersPerTask: 0, requirePlanApproval: false, ...options }),
  });
  return (await harness.waitForRun(run.id, ({ status }) => status === "failed", WAIT_MS)).failure;
}

describe("what a failed run says about its cause", () => {
  it("is what stopped the conductor's turn, and when to try again", async () => {
    expect(await failureOf(ended("failed", LIMIT))).toEqual({
      ...LIMIT,
      message: `Conductor failed to produce a valid plan: ${LIMIT.message}`,
    });
  });

  it("is no provider's fault when the conductor's plan cannot be used", async () => {
    expect(await failureOf("I would rather not.")).toMatchObject({
      class: "validation_error",
      retryable: false,
    });
  });

  it("is no provider's fault when the project's check fails in the end", async () => {
    const failing: CheckCommandRunner = {
      run: async (cwd, command) => {
        const passed = !cwd.endsWith("integration");
        return { command, passed, exitCode: passed ? 0 : 1, tail: passed ? "ok" : "FAIL" };
      },
    };
    const failure = await failureOf(PLAN, { requireFinalApproval: false }, failing);
    expect(failure).toMatchObject({ class: "validation_error", retryable: false });
    expect(failure!.message).toContain('Integration check "pnpm test" failed');
  });

  it("is unknown when the turn stopped without a word", async () => {
    expect(await failureOf(ended("interrupted"))).toMatchObject({ class: "unknown" });
  });
});
