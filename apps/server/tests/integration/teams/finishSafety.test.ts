import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { ConflictError, type TeamRun } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { removeTempDirs } from "@tests/support/gitRepo.js";

import { ALPHA, folderOf, PASS, result, startRun, WAIT_MS, write } from "./retryRig.js";
import {
  cleanupTeamHarnesses,
  createTeamHarness,
  defaultTeamOptions,
  fencedBlock,
  type TeamTestHarness,
} from "./teamHarness.js";

vi.setConfig({ testTimeout: 180_000 });

afterEach(async () => {
  await cleanupTeamHarnesses();
  removeTempDirs();
});

/** Two finished runs in one project; each worker writes the file `fileFor` names for its goal. */
async function twoFinishedRuns(
  fileFor: (goal: string) => string,
): Promise<{ harness: TeamTestHarness; runs: TeamRun[] }> {
  const harness = createTeamHarness({
    script: (turn) => {
      const role = turn.thread.team?.role;
      const goal = harness.rig.store.getTeamRun(turn.thread.team!.runId)!.goal;
      if (role === "conductor") {
        if (turn.prompt.includes("Write the summary")) return "Done.";
        return fencedBlock("chorus-plan", { summary: "One", risks: [], tasks: [ALPHA] });
      }
      if (role === "reviewer") return fencedBlock("chorus-verdict", PASS);
      writeFileSync(join(folderOf(turn), fileFor(goal)), `${goal}\n`);
      return result();
    },
  });
  const options = defaultTeamOptions({ requirePlanApproval: false, reviewersPerTask: 1 });
  const runs = await Promise.all(
    ["first", "second"].map((goal) =>
      harness.service.create({ projectId: harness.project.id, goal, options }),
    ),
  );
  await Promise.all(
    runs.map((run) =>
      harness.waitForRun(run.id, (r) => r.status === "awaiting_final_approval", WAIT_MS),
    ),
  );
  return { harness, runs };
}

/** Holds every merge into the project open long enough for a second one to run into it. */
function watchProjectMerges(harness: TeamTestHarness): { most: () => number } {
  const merge = harness.git.merge;
  let open = 0;
  let most = 0;
  harness.git.merge = async (cwd, branch, message) => {
    if (cwd !== harness.repo.dir) return merge(cwd, branch, message);
    open += 1;
    most = Math.max(most, open);
    try {
      await new Promise((resolve) => setTimeout(resolve, 100));
      return await merge(cwd, branch, message);
    } finally {
      open -= 1;
    }
  };
  return { most: () => most };
}

describe("finishing a run in a project the owner is working in", () => {
  it("leaves the owner's half-resolved merge as it was and says what to do", async () => {
    const started = await startRun({
      options: { reviewersPerTask: 0 },
      worker: (turn) => {
        write(turn, "alpha.txt");
        return result();
      },
      prepare: ({ repo }) => {
        repo.write("shared.txt", "base\n");
        repo.write("two.txt", "base\n");
        repo.commit("shared");
      },
    });
    await started.settle();
    const { repo, service } = started.harness;
    repo.git("checkout", "--quiet", "-b", "mine", "main");
    repo.write("shared.txt", "mine\n");
    repo.write("two.txt", "mine\n");
    repo.commit("mine");
    repo.git("checkout", "--quiet", "main");
    repo.write("shared.txt", "theirs\n");
    repo.write("two.txt", "theirs\n");
    repo.commit("theirs");
    expect(() => repo.git("merge", "mine")).toThrow();
    repo.write("shared.txt", "resolved by hand\n");
    repo.git("add", "shared.txt");
    const before = {
      merging: repo.git("rev-parse", "MERGE_HEAD"),
      status: repo.git("status", "--porcelain"),
    };

    const refused = await service
      .finish({ runId: started.run.id, action: "merge" })
      .catch((error: unknown) => error);

    expect(refused).toBeInstanceOf(ConflictError);
    expect((refused as Error).message).toBe(
      "You have a merge in progress in this project. Finish or abort it first.",
    );
    expect(repo.git("rev-parse", "MERGE_HEAD")).toBe(before.merging);
    expect(repo.git("status", "--porcelain")).toBe(before.status);
    expect(repo.read("shared.txt")).toBe("resolved by hand\n");

    repo.write("two.txt", "also resolved\n");
    repo.commit("my merge");
    await service.finish({ runId: started.run.id, action: "merge" });
    expect(repo.read("alpha.txt")).toBe("alpha\n");
    expect(repo.git("status", "--porcelain")).toBe("");
  });

  it("merges two runs finished at the same moment one after the other", async () => {
    const { harness, runs } = await twoFinishedRuns((goal) => `${goal}.txt`);
    const merges = watchProjectMerges(harness);

    await Promise.all(
      runs.map((run) => harness.service.finish({ runId: run.id, action: "merge" })),
    );

    expect(merges.most()).toBe(1);
    expect(harness.repo.git("status", "--porcelain")).toBe("");
    expect(harness.repo.git("ls-files").split("\n")).toEqual([
      "README.md",
      "first.txt",
      "second.txt",
    ]);
    expect(runs.map((run) => harness.rig.store.getTeamRun(run.id)!.status)).toEqual([
      "completed",
      "completed",
    ]);
  });

  it("refuses the second of two overlapping runs and leaves the project clean", async () => {
    const { harness, runs } = await twoFinishedRuns(() => "same.txt");
    watchProjectMerges(harness);

    const [first, second] = await Promise.allSettled(
      runs.map((run) => harness.service.finish({ runId: run.id, action: "merge" })),
    );

    expect(first?.status).toBe("fulfilled");
    expect(second).toMatchObject({ status: "rejected", reason: expect.any(ConflictError) });
    expect(harness.repo.git("status", "--porcelain")).toBe("");
    expect(harness.repo.read("same.txt")).toBe("first\n");
    expect(harness.rig.store.getTeamRun(runs[1]!.id)!.status).toBe("awaiting_final_approval");
  });
});
