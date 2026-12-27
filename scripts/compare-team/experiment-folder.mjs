import { createHash } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, relative, resolve, isAbsolute } from "node:path";

import { core } from "./core.mjs";
import { CompareError } from "./errors.mjs";
import { checkoutsOf, git, remotesOf, repositoryRoot } from "./git-trees.mjs";

/**
 * One experiment on disk. The owner writes `plan.json` and, where wanted, `hidden/<task id>/`; the
 * rest is written here. A dry run keeps its results in `dry-run/`, away from real ones.
 */
export function openExperiment(folder, { dryRun = false } = {}) {
  const dir = resolve(folder);
  if (!existsSync(join(dir, "plan.json"))) {
    throw new CompareError(`There is no plan.json in ${dir}.`);
  }
  const results = dryRun ? join(dir, "dry-run") : dir;
  return {
    dir: realpathSync.native(dir),
    dryRun,
    plan: readPlan(join(dir, "plan.json")),
    hiddenDir: (taskId) => join(dir, "hidden", taskId),
    lockFile: join(dir, "lock.json"),
    results,
    logFile: join(results, "results.jsonl"),
    runningFile: join(results, "running.json"),
  };
}

function readPlan(file) {
  let written;
  try {
    written = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch (error) {
    throw new CompareError(`plan.json is not valid JSON: ${error.message}`);
  }
  const parsed = core.ExperimentPlanSchema.safeParse(written);
  if (parsed.success) return parsed.data;
  const problems = parsed.error.issues.map(
    ({ path, message }) => `  ${path.join(".") || "plan"}: ${message}`,
  );
  throw new CompareError(`plan.json cannot be used:\n${problems.join("\n")}`);
}

/** Whether one folder is the other or lies inside it. */
function overlaps(first, second) {
  const isInside = (parent, child) => {
    const path = relative(parent, child);
    return path === "" || (!path.startsWith("..") && !isAbsolute(path));
  };
  return isInside(first, second) || isInside(second, first);
}

/** An agent looks around in its project and above it, so nothing of the experiment may be near one. */
export function checkPlaces(experiment, workRoot) {
  for (const place of [experiment.dir, workRoot]) {
    const root = repositoryRoot(place);
    if (root !== null) {
      throw new CompareError(
        `${place} is inside the Git project ${root}. Keep the experiment outside every project.`,
      );
    }
  }
  if (overlaps(experiment.dir, workRoot)) {
    throw new CompareError(
      `The experiment and the temporary folder ${workRoot} must not contain each other.`,
    );
  }
  for (const repo of new Set(experiment.plan.tasks.map((task) => task.repo))) {
    if (!isAbsolute(repo) || !existsSync(repo)) {
      throw new CompareError(`The project ${repo} must be the full path of a folder that exists.`);
    }
    const root = repositoryRoot(repo);
    if (root === null || realpathSync.native(root) !== realpathSync.native(repo)) {
      throw new CompareError(`${repo} is not the top folder of a Git project.`);
    }
    if (overlaps(realpathSync.native(repo), experiment.dir)) {
      throw new CompareError(`The experiment must not contain the project ${repo}.`);
    }
  }
}

/** What an agent may not open while it works: the experiment, the projects and their addresses. */
export function auditTarget(experiment) {
  const repos = [...new Set(experiment.plan.tasks.map((task) => task.repo))];
  const gitDirs = repos.map((repo) => resolve(repo, git(repo, "rev-parse", "--git-common-dir")));
  const paths = [experiment.dir, ...repos, ...gitDirs, ...repos.flatMap(checkoutsOf)];
  const addresses = repos.flatMap(remotesOf).map(core.webAddressOf);
  return {
    paths: [...new Set(paths.map((path) => resolve(path)))],
    homeDir: homedir(),
    webAddresses: [...new Set(addresses.filter((address) => address !== null))],
  };
}

/** Changes with the plan, with the commits behind its names and with any hidden file. */
export function experimentHash(experiment, commits) {
  const hash = createHash("sha256");
  hash.update(core.planFingerprint(experiment.plan)).update("\0");
  hash.update(JSON.stringify(commits)).update("\0");
  for (const task of experiment.plan.tasks) {
    for (const path of hiddenFilesOf(experiment, task.id)) {
      hash.update(`${task.id}/${path}`).update("\0");
      hash.update(readFileSync(join(experiment.hiddenDir(task.id), path))).update("\0");
    }
  }
  return hash.digest("hex");
}

export function hiddenFilesOf(experiment, taskId) {
  const dir = experiment.hiddenDir(taskId);
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(dir, join(entry.parentPath, entry.name)).replaceAll("\\", "/"))
    .sort();
}

export function writeLock(experiment, commits) {
  const lock = { hash: experimentHash(experiment, commits), commits };
  writeFileSync(experiment.lockFile, `${JSON.stringify(lock, null, 2)}\n`);
}

/** The commits the experiment was prepared with; refuses when anything has changed since. */
export function readLock(experiment) {
  if (!existsSync(experiment.lockFile)) {
    throw new CompareError("This experiment is not prepared yet. Run `prepare` first.");
  }
  const { hash, commits } = JSON.parse(readFileSync(experiment.lockFile, "utf8"));
  if (experimentHash(experiment, commits) !== hash) {
    throw new CompareError(
      existsSync(experiment.logFile) && !experiment.dryRun
        ? "The plan or a hidden file has changed since the first run, so old and new results cannot be put together. Undo the change, or start a new experiment in another folder."
        : "The plan or a hidden file has changed since `prepare`. Run `prepare` again.",
    );
  }
  return commits;
}

export function readLog(experiment) {
  const text = existsSync(experiment.logFile) ? readFileSync(experiment.logFile, "utf8") : "";
  return core.readRunLog(text);
}

/** A crash may have cut off the last line; the next one must not be glued to it. */
export function appendLog(experiment, entry) {
  const text = existsSync(experiment.logFile) ? readFileSync(experiment.logFile, "utf8") : "";
  const kept = text.slice(0, text.lastIndexOf("\n") + 1);
  if (kept !== text) writeFileSync(experiment.logFile, kept);
  appendFileSync(experiment.logFile, `${JSON.stringify(entry)}\n`);
}

/** A dry run starts over each time; real results are never removed here. */
export function clearResults(experiment) {
  if (experiment.dryRun) rmSync(experiment.logFile, { force: true });
}

export function writeReport(experiment) {
  const report = core.buildReport(experiment.plan, readLog(experiment), {
    dryRun: experiment.dryRun,
  });
  const text = core.renderReport(report);
  writeFileSync(join(experiment.results, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  writeFileSync(join(experiment.results, "report.md"), text);
  return { report, text };
}

/** Holds the experiment for this process, so that two runs never write the same results. */
export function holdExperiment(experiment) {
  mkdirSync(experiment.results, { recursive: true });
  const claim = () =>
    writeFileSync(experiment.runningFile, JSON.stringify({ pid: process.pid }), { flag: "wx" });
  try {
    claim();
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    if (isHeldByLiveProcess(experiment.runningFile)) {
      throw new CompareError("This experiment is already running in another window.");
    }
    rmSync(experiment.runningFile, { force: true });
    claim();
  }
  return () => rmSync(experiment.runningFile, { force: true });
}

function isHeldByLiveProcess(file) {
  try {
    process.kill(JSON.parse(readFileSync(file, "utf8")).pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}
