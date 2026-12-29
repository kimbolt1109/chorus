import { tmpdir } from "node:os";
import { join } from "node:path";

import { childEnv } from "./child-env.mjs";
import { CompareError } from "./errors.mjs";
import {
  auditTarget,
  checkPlaces,
  hiddenFilesOf,
  readLog,
  writeLock,
} from "./experiment-folder.mjs";
import { copyProblem, createCopy, fileInCommit, resolveCommit } from "./git-trees.mjs";
import { describe, gradeTree } from "./grading.mjs";
import { runShellCommand } from "./shell-command.mjs";

/** A check that passes only now and then would count luck as skill. */
const REFERENCE_TIMES = 3;

/**
 * Shows that every hidden check can tell solved from unsolved, then locks the plan. Starts no agent.
 */
export async function prepareExperiment(experiment, { signal, say }) {
  const { attempts, interrupted } = readLog(experiment);
  if (attempts.length + interrupted > 0) {
    throw new CompareError(
      "This experiment has already run. Start a new one in another folder to change it.",
    );
  }
  checkPlaces(experiment, tmpdir());
  const env = childEnv(process.env, auditTarget(experiment).paths);
  const commits = {};
  const problems = [];
  for (const task of experiment.plan.tasks) {
    say(`${task.id}: trying its checks`);
    const problem = await tryTask(experiment, task, { env, signal, commits });
    if (problem !== null) problems.push(`${task.id}: ${problem}`);
  }
  if (problems.length > 0) {
    throw new CompareError(
      `Nothing is locked. Repair these tasks first:\n\n${problems.join("\n\n")}`,
    );
  }
  writeLock(experiment, commits);
}

/** What is wrong with a task, or null. */
async function tryTask(experiment, task, { env, signal, commits }) {
  const { plan, workFolders } = experiment;
  const base = resolveCommit(task.repo, task.base);
  const reference = resolveCommit(task.repo, task.reference);
  commits[task.id] = { base, reference };
  for (const commit of [base, reference]) {
    const reason = copyProblem(task.repo, commit);
    if (reason !== null) return `the project cannot be copied: ${reason}.`;
  }
  const own = new Set(hiddenFilesOf(experiment, task.id));
  const missing = task.hiddenFiles.filter(
    (path) => !own.has(path) && fileInCommit(task.repo, reference, path) === null,
  );
  if (missing.length > 0) {
    return `these hidden files are neither in its hidden folder nor in the reference commit: ${missing.join(", ")}.`;
  }

  const hiddenDir = experiment.hiddenDir(task.id);
  const grade = (tree, times) =>
    gradeTree({
      repo: task.repo,
      tree,
      task,
      reference,
      hiddenDir,
      workFolders,
      plan,
      env,
      signal,
      times,
    });
  const before = await grade(base, 1);
  if (before.setupFailed) return `on the base commit: ${before.detail}`;
  if (before.solved) {
    return "its hidden check already passes on the base commit, so it cannot show that anything was solved.";
  }
  const after = await grade(reference, REFERENCE_TIMES);
  if (!after.solved) return `on the reference commit: ${after.detail}`;
  return tryProjectCheck(experiment, task, reference, { env, signal });
}

/**
 * A project check that fails even on the reference would fail every team run. It is tried without the
 * setup, because the agents of a team work in worktrees, which have only what Git keeps.
 */
async function tryProjectCheck({ plan, workFolders }, task, reference, { env, signal }) {
  if (task.projectCheck === null) return null;
  const dir = workFolders.create();
  try {
    const cwd = join(dir, "project");
    createCopy(task.repo, reference, cwd);
    const options = { cwd, env, signal, minutes: plan.minutesPerCheck };
    const check = await runShellCommand(task.projectCheck, options);
    if (check.passed) return null;
    const problem = describe("The project check failed", check);
    return `on a fresh checkout of the reference commit: ${problem}\nA team works in such checkouts, without the setup, so the check must install what it needs, as in "npm ci && npm test".`;
  } finally {
    workFolders.remove(dir);
  }
}
