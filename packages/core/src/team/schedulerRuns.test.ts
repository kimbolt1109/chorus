import { describe, expect, it } from "vitest";

import { createRandom } from "./seededRandom.fixtures.js";
import { RunSimulation, type SimulatedRun } from "./simulatedRun.fixtures.js";

const RUNS = 1_500;

function playAll(): SimulatedRun[] {
  return Array.from({ length: RUNS }, (_, index) => {
    const seed = index + 1;
    try {
      return new RunSimulation(createRandom(seed)).play();
    } catch (error) {
      throw new Error(`seed ${seed}: ${error instanceof Error ? error.message : String(error)}`);
    }
  });
}

describe("whole team runs under changing memory, busy accounts and quota that runs out", () => {
  it(
    "keeps to the limits, never stalls, gives nothing up that could wait, guards files and seats each reviewer once",
    { timeout: 60_000 },
    () => {
      const runs = playAll();

      const ends = runs.map((run) => run.end);
      expect(ends.filter((end) => end === "integration").length).toBeGreaterThan(RUNS / 3);
      const seen = new Set(runs.flatMap((run) => [...run.seen]));
      for (const type of [
        "start_worker",
        "start_pipeline_stage",
        "start_judge",
        "start_reviews",
        "seat_reviewers",
        "send_back",
        "park_task",
        "hand_over",
        "restart",
        "go_on",
        "carry_out",
        "worn_out",
      ]) {
        expect(seen).toContain(type);
      }
    },
  );
});
