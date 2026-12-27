import { afterEach, describe, expect, it, vi } from "vitest";

import { removeTempDirs, repoAt } from "@tests/support/gitRepo.js";

import { folderOf, result, startRun, write } from "./retryRig.js";
import { cleanupTeamHarnesses, type RecordedTurn } from "./teamHarness.js";

vi.setConfig({ testTimeout: 300_000, hookTimeout: 60_000 });

afterEach(async () => {
  await cleanupTeamHarnesses();
  removeTempDirs();
});

describe("a run without reviewers", () => {
  it.each([
    ["commits on a branch of its own", ["switch", "-c", "feat/alpha"], true],
    ["leaves its work uncommitted on a branch of its own", ["switch", "-c", "feat/alpha"], false],
    ["takes its folder off every branch", ["checkout", "--detach"], false],
  ])("merges the work of a worker that %s", async (_, leaveBranch, commits) => {
    const run = await startRun({
      options: { reviewersPerTask: 0 },
      worker: (turn: RecordedTurn) => {
        const folder = repoAt(folderOf(turn));
        folder.git(...leaveBranch);
        write(turn, "alpha.txt", "the work\n");
        if (commits) folder.commit("work");
        return result();
      },
    });

    await run.settle();

    expect(run.task().status).toBe("merged");
    expect(run.merged("alpha.txt")).toBe("the work");
  });
});
