import { join } from "node:path";

import {
  failsTheSameWay,
  withoutFolders,
  type BaseCheck,
  type Project,
  type TeamRun,
} from "@chorus/core";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import { getLogger, type Logger } from "@/lib/logger.js";

import { runAndRestore } from "./checkRestore.js";
import type { TeamPersistence } from "./teamPersistence.js";
import type { CheckCommandRunner, CheckRunResult } from "./teamPorts.js";
import type { CheckOutput } from "./teamPrompts.js";
import { BASELINE_PREFIX, removeWorktreeSafely } from "./teamSessionPool.js";

/** Kept on tasks and put in prompts; a check's failure is at the end of its output. */
const MAX_CHECK_TAIL_CHARS = 4_000;

export interface TeamChecksDeps {
  git: WorkspaceGit;
  persistence: Pick<TeamPersistence, "getRun" | "updateRun" | "postSystem" | "idGenerator">;
  worktreesDir: string;
  /** Omitted means nothing is checked. */
  checkRunner?: CheckCommandRunner;
  logger?: Logger;
}

export interface CheckRun extends CheckOutput {
  /** All the output the runner kept, for comparing two runs. */
  output: string;
}

/** A run of the check that failed, and where its folder came from. */
export interface FailedCheck {
  command: string;
  output: string;
  folder: string;
  /** The commit the folder branched from. */
  commit: string;
}

export interface BaseComparison {
  base: BaseCheck;
  /** True when the commit already fails the check the same way. */
  sameFailure: boolean;
}

interface BaseRun {
  check: BaseCheck;
  /** The whole output, with the base folder's name taken out. */
  output: string;
}

/**
 * Uriel's own runs of a team run's check command: on the work of a task, and on the commit that work
 * branched from. None of them blocks anything; they are evidence.
 */
export class TeamChecks {
  private readonly logger: Logger;
  private readonly bases = new Map<string, Promise<BaseRun | null>>();

  constructor(private readonly deps: TeamChecksDeps) {
    this.logger = deps.logger ?? getLogger("teams.checks");
  }

  /** The command to run on a task's work, or null when the run has none or turned it off. */
  commandFor(run: TeamRun, project: Project): string | null {
    if (run.options.checkBeforeReview === false || this.deps.checkRunner === undefined) return null;
    const command = (run.options.checkCommand ?? project.checkCommand ?? "").trim();
    return command === "" ? null : command;
  }

  /**
   * Runs the check in `cwd`, then puts its files back so nothing it wrote is ever committed. Null
   * when it could not run or was cancelled.
   */
  async runIn(
    run: TeamRun,
    input: { cwd: string; scope: string; command: string; label: string },
    signal: AbortSignal,
  ): Promise<CheckRun | null> {
    const { checkRunner, git, persistence } = this.deps;
    if (checkRunner === undefined) return null;
    try {
      const result = await runAndRestore(git, {
        cwd: input.cwd,
        scope: input.scope,
        work: () => checkRunner.run(input.cwd, input.command, signal),
        onReplaced: (note) => persistence.postSystem(run.id, `${input.label}: ${note}`),
        logger: this.logger,
      });
      if (signal.aborted) return null;
      return { ...toCheck(input.command, result), output: result.tail };
    } catch (error) {
      this.logger.warn("could not run the check", { runId: run.id, cwd: input.cwd, error });
      return null;
    }
  }

  /** Compares a failing run with the check on its starting commit; null when that gave no answer. */
  async compareWithBase(
    run: TeamRun,
    project: Project,
    failed: FailedCheck,
    signal: AbortSignal,
  ): Promise<BaseComparison | null> {
    const base = await this.baseRun(run, project, failed, signal);
    if (base === null) return null;
    const sameFailure =
      !base.check.passed && failsTheSameWay(failed.output, base.output, [failed.folder]);
    return { base: base.check, sameFailure };
  }

  /**
   * The check on one commit, in a folder like the ones tasks get. Taken once per commit and command
   * and kept on the run. Null when it could not be taken or ran out of time.
   */
  private baseRun(
    run: TeamRun,
    project: Project,
    { command, commit }: FailedCheck,
    signal: AbortSignal,
  ): Promise<BaseRun | null> {
    const key = [run.id, commit, command].join("\n");
    let taking = this.bases.get(key);
    if (taking !== undefined) return taking;
    const kept = this.deps.persistence
      .getRun(run.id)
      ?.baseChecks?.find((check) => check.commit === commit && check.command === command);
    // After a restart only the kept tail is left to compare with.
    if (kept !== undefined) return Promise.resolve({ check: kept, output: kept.tail });
    taking = this.takeBaseRun(run, project, command, commit, signal).then((taken) => {
      if (taken === null) this.bases.delete(key);
      return taken;
    });
    this.bases.set(key, taking);
    return taking;
  }

  private async takeBaseRun(
    run: TeamRun,
    project: Project,
    command: string,
    commit: string,
    signal: AbortSignal,
  ): Promise<BaseRun | null> {
    const { checkRunner, git, persistence, worktreesDir } = this.deps;
    if (checkRunner === undefined) return null;
    const uid = persistence
      .idGenerator()
      .replace(/[^a-z0-9]/gi, "")
      .slice(0, 8);
    const path = join(worktreesDir, `team-${run.id}`, `${BASELINE_PREFIX}${uid}`);
    try {
      await git.createWorktree(project.path, {
        path,
        branch: commit,
        baseRef: commit,
        existingBranch: true,
      });
      try {
        const result = await checkRunner.run(path, command, signal);
        if (signal.aborted) return null;
        if (result.timedOut === true) {
          this.logger.warn("the check on a base commit timed out", { runId: run.id, commit });
          return null;
        }
        const output = withoutFolders(result.tail, [path]);
        const check = { ...toCheck(command, { ...result, tail: output }), commit };
        persistence.updateRun(run.id, (current) => ({
          ...current,
          baseChecks: [...(current.baseChecks ?? []), check],
        }));
        if (!check.passed) {
          persistence.postSystem(
            run.id,
            `The check \`${command}\` also fails on commit ${commit.slice(0, 8)}, run in a fresh folder with no installed dependencies. Work branched from there is not blamed for failing the same way; any other failure counts against it, and a passing check counts as a pass.`,
          );
        }
        return { check, output };
      } finally {
        await removeWorktreeSafely(git, project.path, path, this.logger);
      }
    } catch (error) {
      this.logger.warn("could not run the check on a base commit", {
        runId: run.id,
        commit,
        error,
      });
      return null;
    }
  }
}

function toCheck(command: string, result: CheckRunResult): CheckOutput {
  return { command, passed: result.passed, tail: result.tail.slice(-MAX_CHECK_TAIL_CHARS) };
}
