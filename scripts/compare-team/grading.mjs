import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { createCopy, fileInCommit } from "./git-trees.mjs";
import { runShellCommand } from "./shell-command.mjs";

/** A folder whose name says nothing; it holds one copy of a project and is removed after use. */
export function createWorkFolder() {
  return realpathSync.native(mkdtempSync(join(tmpdir(), "ws-")));
}

/** Windows may hold a file for a moment after its program ended; a leftover folder stops nothing. */
export function removeWorkFolder(dir) {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  } catch {
    process.stderr.write(`Could not remove the temporary folder ${dir}\n`);
  }
}

/**
 * Tries the hidden check on a fresh copy of `tree` from `repo`, so nothing an agent left running or
 * lying around takes part. The setup and a check that ran out of time get one more try.
 *
 * @returns {Promise<{ solved: boolean, setupFailed: boolean, detail: string }>}
 */
export async function gradeTree(input) {
  const { repo, tree, task, reference, hiddenDir, plan, env, signal, times = 1 } = input;
  const dir = createWorkFolder();
  try {
    const project = join(dir, "project");
    createCopy(repo, tree, project);
    addHiddenFiles(project, { task, reference, hiddenDir });
    const options = { cwd: project, env, signal, minutes: plan.minutesPerCheck };
    const setup = await runSetup(task, options);
    if (!setup.passed) {
      return { solved: false, setupFailed: true, detail: describe("The setup failed", setup) };
    }
    let check;
    for (let turn = 0; turn < times; turn += 1) {
      check = await runShellCommand(task.hiddenCheck, options);
      if (check.timedOut) check = await runShellCommand(task.hiddenCheck, options);
      if (!check.passed) {
        const detail = describe("The hidden check failed", check);
        return { solved: false, setupFailed: false, detail };
      }
    }
    return { solved: true, setupFailed: false, detail: check.tail };
  } finally {
    removeWorkFolder(dir);
  }
}

/**
 * Grades what a side delivered. When the setup fails, the setup of the untouched base commit tells
 * whether the work broke it. If that fails as well, the cause is outside, such as a lost network.
 *
 * @returns {Promise<object>} the part of the `SideRecord` that grading decides
 */
export async function gradeDelivery({ repo, tree, commits, ...input }) {
  const grade = () => gradeTree({ ...input, repo, tree, reference: commits.reference });
  let graded = await grade();
  if (graded.setupFailed) {
    const problem = await setupProblem({ ...input, base: commits.base });
    if (problem !== null) return { solved: false, detail: graded.detail, outsideError: problem };
    graded = await grade();
  }
  return { solved: graded.solved, detail: graded.solved ? null : graded.detail };
}

/** Why the setup fails on a fresh copy of the base commit, or null when it works there. */
async function setupProblem({ task, base, plan, env, signal }) {
  const dir = createWorkFolder();
  try {
    const cwd = join(dir, "project");
    createCopy(task.repo, base, cwd);
    const setup = await runSetup(task, { cwd, env, signal, minutes: plan.minutesPerCheck });
    return setup.passed ? null : describe("The setup fails without the work as well", setup);
  } finally {
    removeWorkFolder(dir);
  }
}

/** The files the task names come from the reference commit; the owner's own go over them. */
function addHiddenFiles(project, { task, reference, hiddenDir }) {
  for (const path of task.hiddenFiles) {
    const bytes = fileInCommit(task.repo, reference, path);
    if (bytes === null) continue;
    mkdirSync(dirname(join(project, path)), { recursive: true });
    writeFileSync(join(project, path), bytes);
  }
  if (existsSync(hiddenDir)) cpSync(hiddenDir, project, { recursive: true, force: true });
}

export async function runSetup(task, options) {
  if (task.setup === null) return { passed: true, timedOut: false, tail: "" };
  const first = await runShellCommand(task.setup, options);
  return first.passed ? first : runShellCommand(task.setup, options);
}

export function describe(what, { timedOut, tail }) {
  return `${what}${timedOut ? " (out of time)" : ""}${tail === "" ? "" : `:\n${tail}`}`;
}
