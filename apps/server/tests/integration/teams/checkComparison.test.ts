import { writeFileSync } from "node:fs";
import { join } from "node:path";

import type { TeamRun } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TeamChecks } from "@/domain/teams/teamChecks.js";
import { createCheckCommandRunner } from "@/infrastructure/process/checkCommandRunner.js";
import { aProject, aTeamRun } from "@tests/support/entities.js";
import {
  createRepo,
  createTempDir,
  createWorkspaceForTests,
  removeTempDirs,
} from "@tests/support/gitRepo.js";

vi.setConfig({ testTimeout: 200_000 });

afterEach(() => {
  removeTempDirs();
});

/** Prints one block per name in failures.json, the way Vitest does, then the count. */
const SUITE = `const names = require("./failures.json");
for (const name of names) {
  console.log(" FAIL  tests/" + name + ".test.ts > " + name + " works");
  console.log("AssertionError: " + name + ": expected 1 to be 2");
  console.log("    at " + __dirname + "/tests/" + name + ".test.ts:3:1");
  for (let i = 0; i < 20; i++) console.log("    " + i + " | const filler = '" + "x".repeat(40) + "';");
}
console.log(" Tests  " + names.length + " failed");
process.exit(1);
`;

const COMMAND = `${JSON.stringify(process.execPath)} suite.cjs`;

const names = (count: number): string[] => Array.from({ length: count }, (_, i) => `old-${i}`);

/** A base commit with these failures, and a task folder whose suite fails with `task`. */
async function setUp(base: string[], task: string[]) {
  const repo = createRepo();
  repo.write("suite.cjs", SUITE);
  repo.write("failures.json", JSON.stringify(base));
  const baseRef = repo.commit("a suite that already fails");
  const git = createWorkspaceForTests();
  const worktreesDir = createTempDir("chorus wt ");
  const cwd = join(worktreesDir, "task");
  await git.createWorktree(repo.dir, { path: cwd, branch: "chorus/task/a", baseRef });

  let run: TeamRun = aTeamRun({ baseRef });
  const persistence = {
    insist: async (write: () => unknown) => write(),
    getRun: () => run,
    updateRun: (_id: string, mutate: (current: TeamRun) => TeamRun) => (run = mutate(run)),
    postSystem: () => undefined,
    idGenerator: () => `${Math.random().toString(36).slice(2, 10)}00000000`,
  } as unknown as ConstructorParameters<typeof TeamChecks>[0]["persistence"];
  const create = () =>
    new TeamChecks({
      git,
      persistence,
      worktreesDir,
      folderSettings: { given: () => new Map() },
      restores: { run: (_folder, restore) => restore() },
      checkRunner: createCheckCommandRunner({ env: { ...process.env } }),
    });
  const project = aProject({ path: repo.dir });
  const signal = new AbortController().signal;
  writeFileSync(join(cwd, "failures.json"), JSON.stringify(task));

  const compare = async (checks: TeamChecks) => {
    const result = await checks.runIn(
      run,
      { cwd, scope: "team/run/task", command: COMMAND, label: "Task" },
      signal,
    );
    const failed = {
      command: COMMAND,
      output: result!.output,
      truncated: result!.truncated,
      folder: cwd,
      commit: baseRef,
    };
    return checks.compareWithBase(run, project, failed, signal);
  };
  return { create, compare, run: () => run };
}

describe("comparing a task's check with its base commit", () => {
  it("does not excuse a new failure printed before the part of the output that is kept", async () => {
    const base = names(14);
    const { create, compare } = await setUp(base, ["new", ...base]);

    const compared = await compare(create());

    expect(compared).toMatchObject({ sameFailure: false });
  });

  it("still excuses the same long output", async () => {
    const base = names(14);
    const { create, compare } = await setUp(base, base);

    await expect(compare(create())).resolves.toMatchObject({ sameFailure: true });
  });

  it("still excuses the same failure after a restart, when only a cut tail is kept", async () => {
    const base = names(5);
    const { create, compare, run } = await setUp(base, base);
    await expect(compare(create())).resolves.toMatchObject({ sameFailure: true });

    await expect(compare(create())).resolves.toMatchObject({ sameFailure: true });

    expect(run().baseChecks).toHaveLength(1);
  });
});
