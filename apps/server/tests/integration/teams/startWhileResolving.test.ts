import { afterEach, expect, it, vi } from "vitest";

import { removeTempDirs, repoAt } from "@tests/support/gitRepo.js";

import { ALPHA, failed, folderOf, result, WAIT_MS, write } from "./retryRig.js";
import {
  cleanupTeamHarnesses,
  createTeamHarness,
  defaultTeamOptions,
  fencedBlock,
} from "./teamHarness.js";

vi.setConfig({ testTimeout: 300_000, hookTimeout: 60_000 });

afterEach(async () => {
  await cleanupTeamHarnesses();
  removeTempDirs();
});

const planned = (id: string) => ({ ...ALPHA, id, title: id, area: [`${id}.txt`] });

function gate() {
  let open = (): void => undefined;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { opened, open };
}

it("starts a task from what the run holds, not from a merge its resolver has not finished", async () => {
  const resolverCommitted = gate();
  const lateStarted = gate();
  const late: string[] = [];
  const harness = createTeamHarness({
    script: async (turn) => {
      const { role, taskId } = turn.thread.team!;
      if (role === "conductor") {
        if (turn.prompt.includes("Write the summary")) return "Done.";
        const tasks = ["a", "b", "slow1", "slow2", "late"].map(planned);
        return fencedBlock("chorus-plan", { summary: "p", risks: [], tasks });
      }
      if (role === "resolver") {
        write(turn, "shared.txt", "half resolved\n");
        repoAt(folderOf(turn)).commit("the resolver commits by itself");
        resolverCommitted.open();
        await lateStarted.opened;
        return failed("usage limit reached");
      }
      if (taskId === "a" || taskId === "b") write(turn, "shared.txt", `${taskId} version\n`);
      if (taskId?.startsWith("slow") === true) await resolverCommitted.opened;
      if (taskId === "late") {
        late.push(...repoAt(folderOf(turn)).git("ls-files").split("\n"));
        lateStarted.open();
      }
      write(turn, `${taskId}.txt`, "done\n");
      return result();
    },
  });
  const run = await harness.service.create({
    projectId: harness.project.id,
    goal: "Ship",
    options: defaultTeamOptions({
      requirePlanApproval: false,
      reviewersPerTask: 0,
      maxParallel: 2,
    }),
  });

  const refused = await Promise.race(
    ["a", "b"].map((id) =>
      harness.waitForTask(run.id, id, (task) => task.status === "escalated", WAIT_MS),
    ),
  );
  await harness.service.skipTask({ runId: run.id, taskId: refused.id });
  const done = await harness.waitForRun(
    run.id,
    ({ status }) => status === "awaiting_final_approval",
    WAIT_MS,
  );

  expect(late).not.toContain(`${refused.id}.txt`);
  const files = harness.repo.git("ls-tree", "--name-only", done.integrationBranch!).split("\n");
  expect(files).toContain("late.txt");
  expect(files).not.toContain(`${refused.id}.txt`);
});
