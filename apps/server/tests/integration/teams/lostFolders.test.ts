import { existsSync, readdirSync, symlinkSync } from "node:fs";
import { basename, dirname, join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { createTempDir, removeTempDirs, repoAt } from "@tests/support/gitRepo.js";
import { holdOpen } from "@tests/support/holdOpen.js";

import { startPipelineHarness, type PipelineHarness } from "./pipelineHarness.js";
import { failed, folderOf, startRun, write } from "./retryRig.js";
import { cleanupTeamHarnesses } from "./teamHarness.js";

vi.setConfig({ testTimeout: 240_000, hookTimeout: 60_000 });

let app: PipelineHarness | null = null;

afterEach(async () => {
  await app?.close();
  app = null;
  await cleanupTeamHarnesses();
  removeTempDirs();
});

/** A run in the real app that waits for its plan to be approved: two stages, draft then polish. */
async function plannedRun() {
  const harness = await startPipelineHarness();
  app = harness;
  const claude = { profileId: "claude", model: "replay-fast" };
  const codex = { profileId: "codex", model: "replay-fast" };
  const agents = [claude, codex];
  const { id } = await harness.createRun("Run the pipeline draft and polish", {
    conductor: claude,
    routing: {
      easy: agents,
      medium: agents,
      hard: agents,
      hardest: agents,
      reviewers: agents,
      judges: agents,
    },
    reviewersPerTask: 1,
    requirePlanApproval: true,
    requireFinalApproval: true,
    usageCutoffPercent: 100,
  });
  await harness.waitForRun(id, (run) => run.status === "awaiting_plan_approval");
  await harness.approvePlan(id);
  const settled = () =>
    harness.waitForRun(id, (run) => run.status === "awaiting_final_approval", 150_000);
  return { harness, id, settled };
}

describe("what git cannot delete of a run's folders", () => {
  it("goes when the run is finished, but nothing that a link in it points to", async () => {
    const { harness, id, settled } = await plannedRun();
    await settled();
    const owner = repoAt(createTempDir("chorus owner "));
    owner.write("lib/index.js", "1\n");
    harness.repo.write(".git/info/exclude", "node_modules\n");
    const runFolder = join(harness.dataDir, "worktrees", `team-${id}`);
    symlinkSync(owner.dir, join(runFolder, "integration", "node_modules"), "junction");

    await harness.finish(id, "merge");

    await vi.waitFor(() => expect(existsSync(runFolder)).toBe(false), 20_000);
    expect(owner.exists("lib/index.js")).toBe(true);
    expect(
      harness
        .messages(id)
        .map((message) => message.text)
        .join("\n"),
    ).not.toContain(" stays");
  });

  it.runIf(process.platform === "win32")(
    "is only what a program has open when the run is cancelled, and goes after that",
    async () => {
      const run = await startRun({
        prepare: (harness) => harness.repo.write(".git/info/exclude", "node_modules\n"),
        worker: (turn) => {
          repoAt(folderOf(turn)).write("node_modules/big/index.js", "1\n");
          repoAt(folderOf(turn)).write("node_modules/tool/index.js", "1\n");
          write(turn, "alpha.txt");
          return failed("no idea");
        },
      });
      await run.escalate();
      const path = folderOf(run.turnsOf("worker")[0]!);
      const runFolder = dirname(path);
      const release = await holdOpen(join(path, "node_modules", "tool"), 120_000);
      try {
        await run.harness.service.cancel({ runId: run.run.id });

        expect(readdirSync(runFolder)).toEqual([basename(path)]);
        expect(readdirSync(path).sort()).toEqual([".uriel-removed", "node_modules"]);
        expect(readdirSync(join(path, "node_modules"))).toEqual(["tool"]);
        expect(run.messages()).not.toContain(" stays");
      } finally {
        await release();
      }
      await vi.waitFor(() => expect(existsSync(runFolder)).toBe(false), 20_000);
    },
  );
});
