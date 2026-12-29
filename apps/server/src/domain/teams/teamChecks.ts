import { join } from "node:path";

import {
  failsTheSameWay,
  withoutFolders,
  type BaseCheck,
  type CheckOutput,
  type Project,
  type TeamRun,
} from "@chorus/core";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import type { FolderRestores } from "@/domain/threads/folderRestores.js";
import { getLogger, type Logger } from "@/lib/logger.js";

import { checkOutputOf } from "./checkOutputs.js";
import { deservesSecondRun, RERUN_WITHIN_MS, unsteadyCheckNotice } from "./checkRerun.js";
import { runAndRestore } from "./checkRestore.js";
import type { FolderSettings } from "./folderSettings.js";
import { LeftByChecks } from "./leftByChecks.js";
import { removeWorktreeSafely } from "./taskFolders.js";
import type { TeamPersistence } from "./teamPersistence.js";
import type { CheckCommandRunner, CheckRunResult } from "./teamPorts.js";
import { BASELINE_PREFIX } from "./runFolders.js";
import type { Sleep } from "./transientRetry.js";

/** Kept on tasks and put in prompts. */
const STORED_CHECK_CHARS = 4_000;

export interface TeamChecksDeps {
  git: WorkspaceGit;
  persistence: Pick<
    TeamPersistence,
    "getRun" | "idGenerator" | "insist" | "postSystem" | "updateRun"
  >;
  folderSettings: Pick<FolderSettings, "given">;
  worktreesDir: string;
  /** Turns that would begin in a folder wait while its files are put back. */
  restores: Pick<FolderRestores, "run">;
  /** Omitted means nothing is checked. */
  checkRunner?: CheckCommandRunner;
  /** The wait before files that could not be put back are tried again; omitted means a real timer. */
  sleep?: Sleep;
  logger?: Logger;
}

export interface CheckRun extends CheckOutput {
  /** All the output the runner kept, for comparing two runs. */
  output: string;
  /** The output lost its start. */
  truncated?: boolean;
  durationMs?: number;
  /** The run as it was, for a reader with another budget. */
  result: CheckRunResult;
}

interface CheckInput {
  cwd: string;
  /** Names the checkpoint the folder is put back to. */
  scope: string;
  command: string;
  /** Begins what the run is told about this check. */
  label: string;
}

/** A run of the check that failed, and where its folder came from. */
export interface FailedCheck {
  command: string;
  output: string;
  /** The output lost its start. */
  truncated?: boolean;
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
  truncated?: boolean;
}

/**
 * Uriel's own runs of a team run's check command: on the work of a task, and on the commit that work
 * branched from. None of them blocks anything; they are evidence.
 */
export class TeamChecks {
  private readonly logger: Logger;
  private readonly bases = new Map<string, Promise<BaseRun | null>>();
  private readonly left = new LeftByChecks();

  constructor(private readonly deps: TeamChecksDeps) {
    this.logger = deps.logger ?? getLogger("teams.checks");
  }

  /** The command to run on a task's work, or null when the run has none or turned it off. */
  commandFor(run: TeamRun, project: Project): string | null {
    if (run.options.checkBeforeReview === false || this.deps.checkRunner === undefined) return null;
    const command = (run.options.checkCommand ?? project.checkCommand ?? "").trim();
    return command === "" ? null : command;
  }

  /** Throws while what a check changed in `cwd` cannot be put back; see `LeftByChecks`. */
  settle(cwd: string): Promise<void> {
    return this.left.settle(cwd);
  }

  /**
   * Runs the check in `cwd`, then puts its files back so nothing it wrote is ever committed; `settle`
   * throws when it could not. Null when the check could not run or was cancelled. With
   * `confirmFailure`, a failure that came quickly is run once more on the same files, and counts only
   * when it comes back.
   */
  async runIn(
    run: TeamRun,
    input: CheckInput & { confirmFailure?: boolean },
    signal: AbortSignal,
  ): Promise<CheckRun | null> {
    const first = await this.runOnce(run, input, signal);
    if (first === null || input.confirmFailure !== true) return first;
    if (!deservesSecondRun(first.result, RERUN_WITHIN_MS.review)) return first;
    const second = await this.runOnce(run, input, signal);
    if (signal.aborted) return null;
    if (second === null || second.result.timedOut === true) return first;
    if (second.passed) {
      const notice = unsteadyCheckNotice(first.result, input.cwd);
      this.deps.persistence.postSystem(run.id, `${input.label}: ${notice}`);
    }
    return second;
  }

  private async runOnce(
    run: TeamRun,
    input: CheckInput,
    signal: AbortSignal,
  ): Promise<CheckRun | null> {
    const { checkRunner, folderSettings, git, persistence, restores, sleep } = this.deps;
    if (checkRunner === undefined) return null;
    await this.settle(input.cwd);
    try {
      const result = await runAndRestore(git, {
        cwd: input.cwd,
        scope: input.scope,
        given: folderSettings.given(run.id, input.cwd),
        work: () => checkRunner.run(input.cwd, input.command, signal),
        onReplaced: (note) => persistence.postSystem(run.id, `${input.label}: ${note}`),
        restores,
        left: this.left,
        signal,
        sleep,
        logger: this.logger,
      });
      if (signal.aborted) return null;
      const { output = result.tail, truncated } = result;
      const check = checkOutputOf(result, STORED_CHECK_CHARS, [input.cwd]);
      const { durationMs } = result;
      return { ...check, command: input.command, durationMs, output, truncated, result };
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
    const cut = failed.truncated === true || base.truncated === true;
    const sameFailure =
      !base.check.passed && failsTheSameWay(failed.output, base.output, [failed.folder], cut);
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
    // After a restart only the kept text is left. A failing one that was cut cannot be compared with
    // a task's whole output, so the commit is checked again. Older checks do not say so.
    const isWhole = kept?.cut !== true && (kept?.tail.length ?? 0) < STORED_CHECK_CHARS;
    if (kept !== undefined && (kept.passed || isWhole)) {
      return Promise.resolve({ check: kept, output: kept.tail });
    }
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
        const output = withoutFolders(result.output ?? result.tail, [path]);
        const kept = checkOutputOf(result, STORED_CHECK_CHARS, [path]);
        const { durationMs } = result;
        const check: BaseCheck = { ...kept, command, durationMs, commit };
        const isThis = (other: BaseCheck) => other.commit === commit && other.command === command;
        const taken = persistence.getRun(run.id)?.baseChecks?.some(isThis) === true;
        const note = (current: TeamRun): TeamRun => ({
          ...current,
          baseChecks: [...(current.baseChecks ?? []).filter((other) => !isThis(other)), check],
        });
        await persistence.insist(() => persistence.updateRun(run.id, note), signal);
        if (!check.passed && !taken) {
          persistence.postSystem(
            run.id,
            `The check \`${command}\` also fails on commit ${commit.slice(0, 8)}, run in a fresh folder with no installed dependencies. Work branched from there is not blamed for failing the same way; any other failure counts against it, and a passing check counts as a pass.`,
          );
        }
        return { check, output, truncated: result.truncated };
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
