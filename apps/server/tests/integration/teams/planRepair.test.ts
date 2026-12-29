import type { PlannedTask } from "@chorus/core";
import { afterEach, expect, it, vi } from "vitest";

import { removeTempDirs } from "@tests/support/gitRepo.js";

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

const task = (id: string, dependsOn: string[] = []): PlannedTask => ({
  id,
  title: `Task ${id}`,
  brief: `Do ${id}`,
  dependsOn,
  area: [],
  kind: "implement",
  difficulty: "easy",
  topology: "solo",
  acceptance: ["It works"],
});
const plan = (tasks: PlannedTask[], rest: object = { risks: [] }) =>
  fencedBlock("chorus-plan", { summary: "Plan", tasks, ...rest });

async function planWith(...replies: string[]) {
  const prompts: string[] = [];
  const harness = createTeamHarness({
    script: ({ prompt }) => {
      prompts.push(prompt);
      return replies[prompts.length - 1] ?? "no block";
    },
  });
  const run = await harness.service.create({
    projectId: harness.project.id,
    goal: "Ship it",
    options: defaultTeamOptions({ requirePlanApproval: true }),
  });
  const ended = await harness.waitForRun(
    run.id,
    ({ status }) => status === "awaiting_plan_approval" || status === "failed",
  );
  return { ended, prompts };
}

it("tells the planner every mistake in the task graph, so one repair is enough", async () => {
  const { ended, prompts } = await planWith(
    plan([task("a", ["ghost"]), task("b"), task("b")]),
    plan([task("a", ["b"]), task("b")]),
  );
  expect(ended).toMatchObject({ status: "awaiting_plan_approval", failure: null });
  expect(prompts).toHaveLength(2);
  expect(prompts[1]).toContain(
    'duplicate task id "b"; task "a" depends on unknown task "ghost". Task ids in the plan: a, b',
  );
});

it("lets the planner repair the graph after it repaired the shape of the block", async () => {
  const { ended, prompts } = await planWith(
    plan([task("a", ["ghost"])], {}),
    plan([task("a", ["ghost"])]),
    plan([task("a")]),
  );
  expect(ended).toMatchObject({ status: "awaiting_plan_approval", failure: null });
  expect(prompts).toHaveLength(3);
});
