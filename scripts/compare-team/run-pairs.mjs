import { tmpdir } from "node:os";

import { childEnv } from "./child-env.mjs";
import { core } from "./core.mjs";
import { createDryRun, toDryPlan } from "./dry-run.mjs";
import { CompareError } from "./errors.mjs";
import { appendLog, auditTarget, checkPlaces, readLog, writeReport } from "./experiment-folder.mjs";
import { createWorkFolder, removeWorkFolder } from "./grading.mjs";
import { prepareAccounts, runSide } from "./sides.mjs";
import { startUriel } from "./uriel-app.mjs";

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
 * @returns {Promise<string>} why it ended
 */
export async function runPairs(experiment, commits, options) {
  const { rates, keepGoing, limit, signal, say } = options;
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
    env: childEnv(process.env, audit.paths),
    goalOf: dryRun?.goalOf ?? ((task) => task.goal),
    quietMs: dryRun === null ? QUIET_MS : 0,
  };
  const pairs = core.orderPairs(plan);
  for (let attempts = 0; attempts < limit; attempts += 1) {
    if (decisionOf(experiment, { keepGoing }) !== null) return "The experiment is decided.";
    const next = core.nextPair(pairs, readLog(experiment).attempts);
    if (next === null) return "All planned pairs are done.";
    const stops = await checkAccounts(run);
    if (stops.length > 0) {
      return `Stopped to keep some of your quota: ${stops.join("; ")}. Start it again later to go on.`;
    }
    const record = await runPair(run, next);
    appendLog(experiment, record);
    writeReport(experiment);
    const outcome = record.status === "void" ? "will run again after an outside error" : "finished";
    say(`Pair ${next.pair.index} of at most ${pairs.length} (${next.pair.taskId}): ${outcome}`);
  }
  return `Stopped after ${limit} ${limit === 1 ? "attempt" : "attempts"}, as asked.`;
}

/** Runs both sides back to back, so that the hour and the state of the provider are the same. */
async function runPair(run, { pair, voids }) {
  const task = run.plan.tasks.find(({ id }) => id === pair.taskId);
  const startedAt = new Date().toISOString();
  appendLog(run.experiment, { type: "started", index: pair.index, at: startedAt });
  run.dryRun?.startPair(pair.index);
  const sides = { team: null, one: null };
  for (const side of pair.first === "team" ? ["team", "one"] : ["one", "team"]) {
    sides[side] = await runSide(run, side, task);
    // The pair is void already, so the other side would only use quota.
    if (core.settleAttempt(sides, voids) === "void") break;
  }
  return {
    type: "attempt",
    index: pair.index,
    taskId: pair.taskId,
    status: core.settleAttempt(sides, voids),
    ...sides,
    startedAt,
    endedAt: new Date().toISOString(),
  };
}

/** Refuses when the group cannot work as a team, and names the quota windows that are too full. */
async function checkAccounts(run) {
  const { plan } = run;
  const dir = createWorkFolder();
  try {
    const uriel = await startUriel({
      dir,
      env: run.env,
      ...(run.dryRun === null ? {} : { replayScenarios: [] }),
    });
    try {
      const probed = await prepareAccounts(uriel, plan);
      const { canRunTeam, teamReason } = core.describeGroup(plan.group, probed);
      if (!canRunTeam) throw new CompareError(`The group cannot work as a team. ${teamReason}`);
      const entries = await Promise.all(
        probed.map((entry) =>
          entry.capabilities.reportsQuota
            ? uriel
                .rpc("providers.refreshQuota", { profileId: entry.profile.id })
                .catch(() => entry)
            : entry,
        ),
      );
      return core.quotaStops(plan.group, entries);
    } finally {
      await uriel.close();
    }
  } finally {
    removeWorkFolder(dir);
  }
}
