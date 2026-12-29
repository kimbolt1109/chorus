import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { removeTempDirs } from "@tests/support/gitRepo.js";

import { ALPHA, PASS, result, WAIT_MS } from "./retryRig.js";
import {
  CLAUDE_REF,
  cleanupTeamHarnesses,
  CODEX_REF,
  createTeamHarness,
  defaultTeamOptions,
  fencedBlock,
  makeProviderEntry,
  type RecordedTurn,
} from "./teamHarness.js";

vi.setConfig({ testTimeout: 200_000 });

afterEach(async () => {
  await cleanupTeamHarnesses();
  removeTempDirs();
});

/** Two runs with one reviewer account that takes one session, held by the first run. */
async function startTwoRuns() {
  let letGo = (): void => undefined;
  const held = new Promise<void>((resolve) => (letGo = resolve));
  const reviewers: RecordedTurn[] = [];
  const harness = createTeamHarness({
    entries: [
      makeProviderEntry("claude-main", "claude", { maxConcurrentSessions: 8 }),
      makeProviderEntry("codex-main", "codex", { maxConcurrentSessions: 1 }),
    ],
    script: async (turn) => {
      const role = turn.thread.team?.role;
      if (role === "conductor") {
        if (turn.prompt.includes("Write the summary")) return "Done.";
        return fencedBlock("chorus-plan", { summary: "One", risks: [], tasks: [ALPHA] });
      }
      if (role === "reviewer") {
        reviewers.push(turn);
        if (reviewers.length === 1) await held;
        return fencedBlock("chorus-verdict", PASS);
      }
      writeFileSync(join(turn.thread.worktree!.path, "alpha.txt"), "alpha\n");
      return result();
    },
  });
  const { routing } = defaultTeamOptions();
  const options = defaultTeamOptions({
    reviewersPerTask: 1,
    requirePlanApproval: false,
    routing: { ...routing, easy: [CLAUDE_REF], reviewers: [CODEX_REF] },
  });
  const start = () =>
    harness.service.create({ projectId: harness.project.id, goal: "Ship it", options });
  const first = await start();
  await vi.waitFor(() => expect(reviewers).toHaveLength(1), { timeout: WAIT_MS });
  const second = await start();
  await harness.waitForTask(second.id, ALPHA.id, (t) => t.status === "awaiting_review", WAIT_MS);
  // Its scheduler has looked by then, and found the account in use.
  await new Promise((resolve) => setTimeout(resolve, 500));
  return { harness, first, second, reviewers, letGo };
}

describe("a run that waits for an account another run is using", () => {
  it("goes on as soon as the other run is done with it", async () => {
    const { harness, second, letGo } = await startTwoRuns();
    letGo();
    await harness.waitForRun(second.id, (r) => r.status === "awaiting_final_approval", WAIT_MS);
  });

  it("goes on when the other run is cancelled", async () => {
    const { harness, first, second, reviewers, letGo } = await startTwoRuns();
    const cancelled = harness.service.cancel({ runId: first.id });
    letGo();
    await cancelled;
    await harness.waitForRun(second.id, (r) => r.status === "awaiting_final_approval", WAIT_MS);
    expect(reviewers).toHaveLength(2);
  });
});
