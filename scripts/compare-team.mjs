#!/usr/bin/env node
/**
 * Finds out on the owner's own tasks whether a team beats its lead model working alone.
 * docs/guides/compare-team-with-one-agent.md explains the plan file and how to read a result.
 *
 *   prepare  shows that every hidden check fails before and passes after, then locks the plan
 *   run      does pairs until the question is decided; only this starts agents and uses quota
 *   report   writes what is known so far
 *
 * Everything is kept in the experiment's folder, which must lie outside every project. Each side
 * works in a temporary copy with a Uriel of its own; the owner's Uriel and projects are not touched.
 *
 * Exit: 0 done, 1 something the owner has to repair, 130 stopped from the keyboard.
 */

import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";

import { CompareError, StoppedError } from "./compare-team/errors.mjs";

const USAGE = `usage: node scripts/compare-team.mjs <prepare | run | report> <experiment folder> [options]

  prepare            try the checks and lock the plan; starts no agent
  run                do the next pairs; uses your quota, and asks before it starts
    --yes            start without asking
    --limit <n>      stop after n attempts
    --keep-going     go on after "the team is not clearly ahead" (only in plans over 60 pairs)
    --dry-run        play every agent with made-up answers; uses no model and no quota
      --one <0-1>    how often one agent is made to solve a task (0.5)
      --team <0-1>   how often the team is made to solve a task (0.7)
  report             write and show the report so far
    --dry-run        the report of the last dry run`;

const OPTIONS = {
  help: { type: "boolean", short: "h", default: false },
  yes: { type: "boolean", default: false },
  limit: { type: "string" },
  "keep-going": { type: "boolean", default: false },
  "dry-run": { type: "boolean", default: false },
  one: { type: "string", default: "0.5" },
  team: { type: "string", default: "0.7" },
};
const say = (text) => process.stdout.write(`${text}\n`);

main().then(
  () => process.exit(0),
  (error) => {
    if (error instanceof StoppedError) {
      say("Stopped. What is finished is kept; start it again to go on.");
      process.exit(130);
    }
    process.stderr.write(`error: ${error instanceof CompareError ? error.message : error.stack}\n`);
    process.exit(1);
  },
);

async function main() {
  const { command, folder, options } = readArguments();
  if (options.help) return say(USAGE);
  const { openExperiment, writeReport } = await import("./compare-team/experiment-folder.mjs");
  const dryRun = options["dry-run"];
  if (command === "report") return say(writeReport(openExperiment(folder, { dryRun })).text);

  const stopper = new AbortController();
  const stop = () => {
    say("Stopping...");
    stopper.abort();
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  if (command === "prepare") return prepare(openExperiment(folder), stopper.signal);
  return run(openExperiment(folder, { dryRun }), options, stopper.signal);
}

function readArguments() {
  let parsed;
  try {
    parsed = parseArgs({ options: OPTIONS, allowPositionals: true });
  } catch (error) {
    throw new CompareError(`${error.message}\n\n${USAGE}`);
  }
  const { values: options, positionals } = parsed;
  const [command, folder, ...rest] = positionals;
  const isKnown = ["prepare", "run", "report"].includes(command);
  if (!options.help && (!isKnown || folder === undefined || rest.length > 0)) {
    throw new CompareError(USAGE);
  }
  return { command, folder, options };
}

async function prepare(experiment, signal) {
  const { describePlan } = (await import("./compare-team/core.mjs")).core;
  const { holdExperiment } = await import("./compare-team/hold.mjs");
  const { prepareExperiment } = await import("./compare-team/prepare.mjs");
  const release = await holdExperiment(experiment);
  try {
    await prepareExperiment(experiment, { signal, say });
  } finally {
    release();
  }
  say("\nEvery check tells solved from unsolved. The plan is locked.\n");
  say("A real run:");
  for (const line of describePlan(experiment.plan)) say(`- ${line}`);
}

async function run(experiment, options, signal) {
  const { core } = await import("./compare-team/core.mjs");
  const { clearResults, readLock, readLog, writeReport } =
    await import("./compare-team/experiment-folder.mjs");
  const { holdExperiment } = await import("./compare-team/hold.mjs");
  const { decisionOf, runPairs } = await import("./compare-team/run-pairs.mjs");
  const limit = options.limit === undefined ? Infinity : readNumber("--limit", options.limit, 1);
  const rates = {
    one: readNumber("--one", options.one, 0, 1),
    team: readNumber("--team", options.team, 0, 1),
  };
  const keepGoing = options["keep-going"];
  if (keepGoing && core.stopRuleFor(experiment.plan).kind === "fixed") {
    throw new CompareError(
      "--keep-going needs a plan of more than 60 pairs. The rule for small plans allows no pairs after its end.",
    );
  }
  const commits = readLock(experiment);
  const release = await holdExperiment(experiment);
  try {
    if (experiment.dryRun) clearResults(experiment);
    else if (decisionOf(experiment, { keepGoing }) === null) {
      describeRealRun(core, experiment.plan, readLog(experiment));
      if (!options.yes) await confirm(signal);
    }
    const ending = await runPairs(experiment, commits, { rates, keepGoing, limit, signal, say });
    say(`\n${ending}\n`);
    say(writeReport(experiment).text);
  } finally {
    release();
  }
}

function describeRealRun(core, plan, log) {
  say("This starts real agents:");
  const { finishedPairs, cost } = core.buildReport(plan, log, { dryRun: false });
  const progress = { finishedPairs, costFactor: cost.factor };
  for (const line of core.describePlan(plan, progress)) say(`- ${line}`);
  say(
    "- The agents work without asking, with the rights of your user account, in temporary copies of the projects.",
  );
}

async function confirm(signal) {
  if (!process.stdin.isTTY) {
    throw new CompareError("Nothing was started. Add --yes to start without being asked.");
  }
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  prompt.on("SIGINT", () => process.emit("SIGINT"));
  try {
    const answer = await prompt.question('\nType "start" to begin: ', { signal });
    if (answer.trim().toLowerCase() !== "start") throw new CompareError("Nothing was started.");
  } catch (error) {
    throw signal.aborted ? new StoppedError() : error;
  } finally {
    prompt.close();
  }
}

function readNumber(name, text, low, high = Infinity) {
  const value = Number(text);
  if (text.trim() === "" || !(value >= low && value <= high)) {
    const range = high === Infinity ? `a number from ${low}` : `a number from ${low} to ${high}`;
    throw new CompareError(`${name} needs ${range}`);
  }
  return value;
}
