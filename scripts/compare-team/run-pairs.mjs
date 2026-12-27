import { tmpdir } from "node:os";

import { checkAccounts } from "./accounts.mjs";
import { childEnv } from "./child-env.mjs";
import { core } from "./core.mjs";
import { createDryRun, toDryPlan } from "./dry-run.mjs";
import { appendLog, auditTarget, checkPlaces, readLog, writeReport } from "./experiment-folder.mjs";
import { runSide } from "./sides.mjs";

/** An agent may go on by itself shortly after its turn, when work in the background ends. */
const QUIET_MS = 10_000;

/** Why no further pair is needed, in the words of the decision; null while one is. */
export function decisionOf(experiment, { keepGoing }) {
  const rule = core.stopRuleFor(experiment.plan);
  const outcomes = core.finishedOutcomes(readLog(experiment).attempts);
  return core.decidePairs(outcomes, keepGoing ? { ...rule, giveUp: "never" } : rule).verdict;
}

/**
 * Runs pairs, one at a time, until the experiment is decided, a quota is nearly used up, `limit`
 * attempts are done or the owner stops it. Everything finished is on disk, so it can go on later.
 *
 * @param {object} options `work` is what starts agents; a test puts its own in place
 * @returns {Promise<string>} why it ended
 */
export async function runPairs(experiment, commits, options) {
  const { rates, keepGoing, limit, signal, say, work = { checkAccounts, runSide } } = options;
  checkPlaces(experiment, tmpdir());
  const audit = auditTarget(experiment);
  const plan = experiment.dryRun ? toDryPlan(experiment.plan) : experiment.plan;
  const dryRun = experiment.dryRun ? createDryRun({ seed: plan.seed, commits, rates }) : null;
  const run = {
    experiment,
    plan,
    commits,
    audit,
    signal,
    dryRun,
    work,
    env: childEnv(process.env, audit.paths),
    goalOf: dryRun?.goalOf ?? ((task) => task.goal),
    quietMs: dryRun === null ? QUIET_MS : 0,
  };
  const pairs = core.orderPairs(plan);
  for (let attempts = 0; attempts < limit; attempts += 1) {
    if (decisionOf(experiment, { keepGoing }) !== null) return "The experiment is decided.";
    const next = core.nextPair(pairs, readLog(experiment).attempts);
    if (next === null) return "All planned pairs are done.";
    const reason = (await work.checkAccounts(run)) ?? (await runPair(run, next));
    if (reason !== null) return `Stopped ${reason}. Start it again later to go on.`;
    const { status } = readLog(experiment).attempts.at(-1);
    const outcome = status === "void" ? "will run again after an outside error" : "finished";
    say(`Pair ${next.pair.index} of at most ${pairs.length} (${next.pair.taskId}): ${outcome}`);
  }
  return `Stopped after ${limit} ${limit === 1 ? "attempt" : "attempts"}, as asked.`;
}

/**
 * Runs both sides back to back, so that the hour and the state of the provider are the same, and
 * writes down how the attempt went.
 *
 * @returns {Promise<string | null>} why the run has to stop before the second side
 */
async function runPair(run, { pair, voids }) {
  const { experiment, work } = run;
  const task = run.plan.tasks.find(({ id }) => id === pair.taskId);
  const startedAt = new Date().toISOString();
  appendLog(experiment, { type: "started", index: pair.index, at: startedAt });
  run.dryRun?.startPair(pair.index);
  const sides = { team: null, one: null };
  const finish = (status) => {
    const { index, taskId } = pair;
    const endedAt = new Date().toISOString();
    appendLog(experiment, { type: "attempt", index, taskId, status, ...sides, startedAt, endedAt });
    writeReport(experiment);
  };
  try {
    for (const side of pair.first === "team" ? ["team", "one"] : ["one", "team"]) {
      // The pair is void already, so the other side would only use quota.
      if (core.settleAttempt(sides, voids) === "void") break;
      // One agent ignores the cutoff, but a team could not start its agents.
      const reason = side === "team" && sides.one !== null ? await work.checkAccounts(run) : null;
      if (reason !== null) {
        finish("stopped");
        return reason;
      }
      sides[side] = await work.runSide(run, side, task);
    }
  } catch (error) {
    // The report still has to tell what the side that is done has used.
    if (sides.team !== null || sides.one !== null) finish("stopped");
    throw error;
  }
  finish(core.settleAttempt(sides, voids));
  return null;
}
