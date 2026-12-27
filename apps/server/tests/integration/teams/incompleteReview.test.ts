import { afterEach, describe, expect, it, vi } from "vitest";

import { removeTempDirs } from "@tests/support/gitRepo.js";

import { agents, failed, PASS, result, startRun, WAIT_MS, write, type Reply } from "./retryRig.js";
import { cleanupTeamHarnesses, fencedBlock } from "./teamHarness.js";

vi.setConfig({ testTimeout: 200_000 });

afterEach(async () => {
  await cleanupTeamHarnesses();
  removeTempDirs();
});

const REJECTED = {
  decision: "fail",
  score: 20,
  summary: "Not done",
  issues: [{ severity: "blocker", description: "alpha.txt says the wrong thing" }],
};

/** Two reviewers per round; `answers` gives what the first and the second of a round reply. */
function reviewed(answers: (round: number) => [Reply, Reply], maxReviewRounds = 3) {
  const seen = new Map<number, number>();
  return startRun({
    entries: agents(),
    options: { reviewersPerTask: 2, maxReviewRounds },
    worker: (turn, call) => {
      write(turn, "alpha.txt", `version ${call}\n`);
      return result();
    },
    reviewer: (turn) => {
      const round = Number(/^Reviewer R(\d+)/.exec(turn.thread.title)?.[1]);
      const index = seen.get(round) ?? 0;
      seen.set(round, index + 1);
      return answers(round)[index]!;
    },
  });
}

const pass = fencedBlock("chorus-verdict", PASS);
const reject = fencedBlock("chorus-verdict", REJECTED);

describe("a review round that lost a reviewer", () => {
  it("sends the work back when the reviewer that answered rejected it", async () => {
    const rig = await reviewed((round) =>
      round === 1 ? [reject, failed("The model is overloaded")] : [pass, pass],
    );
    await rig.harness.waitForTask(rig.run.id, "alpha", (t) => t.status === "merged", WAIT_MS);

    const fix = rig.turnsOf("worker")[1]!;
    expect(fix.prompt).toContain("alpha.txt says the wrong thing");
    expect(rig.task().reviewGap).toBeUndefined();
    expect(rig.messages()).toMatch(
      /Review round 1 is missing 1 of 2 verdicts \(.*The model is overloaded.*\)\. Another reviewer rejected the work, so it goes back now\./,
    );
  });

  it("still waits for the owner when the reviewer that answered passed it", async () => {
    const rig = await reviewed(() => [pass, failed("The model is overloaded")]);
    const task = await rig.escalate("incomplete (1/2 verdicts)");
    expect(task.reviewGap).toBe(true);
    expect(rig.turnsOf("worker")).toHaveLength(1);
  });

  it("escalates a rejected last round for the rejection, not for the lost reviewer", async () => {
    const rig = await reviewed(() => [reject, failed("The model is overloaded")], 1);
    const task = await rig.escalate("Review did not pass after 1 of 1 rounds");
    expect(task.reviewGap).toBeUndefined();
    expect(rig.messages()).toContain("Another reviewer rejected the work.");
  });
});
