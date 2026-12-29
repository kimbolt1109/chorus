import {
  failsTheSameWay,
  outputLabel,
  type MergeBlame,
  type Project,
  type TeamRun,
} from "@chorus/core";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import type { FolderRestores } from "@/domain/threads/folderRestores.js";
import type { Logger } from "@/lib/logger.js";

import { checkOutputOf } from "./checkOutputs.js";
import { deservesSecondRun, RERUN_WITHIN_MS, unsteadyCheckNotice } from "./checkRerun.js";
import { runAndRestore } from "./checkRestore.js";
import type { FolderSettings } from "./folderSettings.js";
import { LeftByChecks } from "./leftByChecks.js";
import { mergeBlamesInMemory, type MergeBlames } from "./mergeBlames.js";
import type { TeamChecks } from "./teamChecks.js";
import type { CheckCommandRunner, CheckRunResult } from "./teamPorts.js";
import type { Sleep } from "./transientRetry.js";

/** A notice quotes this much of a failing check. */
const QUOTED_CHECK_CHARS = 1_000;

export interface IntegrationCheckDeps {
  git: WorkspaceGit;
  checkRunner: CheckCommandRunner;
  folderSettings: Pick<FolderSettings, "given">;
  /** Turns that would begin in a folder wait while its files are put back. */
  restores: Pick<FolderRestores, "run">;
  /** The wait before files that could not be put back are tried again; omitted means a real timer. */
  sleep?: Sleep;
  logger: Logger;
  onNotice?: (runId: string, text: string) => void;
  /** Omitted, they last as long as the process. */
  blames?: MergeBlames;
}

export interface IntegrationCheckRequest {
  runId: string;
  /** The run's integration folder. */
  cwd: string;
  command: string;
  signal?: AbortSignal;
}

export interface MergeCheckRequest {
  run: TeamRun;
  project: Project;
  /** Planned id of the task being merged. */
  taskId: string;
  cwd: string;
  command: string;
  checks: Pick<TeamChecks, "compareWithBase">;
  signal: AbortSignal;
}

interface Checked {
  tree: string;
  command: string;
  result: CheckRunResult;
  /** Its failure was seen twice, by a second run or on the files before a merge: it is no accident. */
  confirmed: boolean;
}

interface MergePoint {
  commit: string;
  tree: string;
}

/**
 * The check as it runs in a run's integration folder. The last result is kept with the files it was
 * taken on, so that the same files are not checked twice and a merge can be compared with what was
 * there before it.
 */
export class IntegrationCheck {
  private readonly last = new Map<string, Checked>();
  private readonly blames: MergeBlames;
  private readonly left = new LeftByChecks();

  constructor(private readonly deps: IntegrationCheckDeps) {
    this.blames = deps.blames ?? mergeBlamesInMemory();
  }

  /** The merges that broke the check since it last passed, oldest first. */
  brokenBy(runId: string): readonly MergeBlame[] {
    return this.blames.get(runId);
  }

  /** Throws while what a check changed in `cwd` cannot be put back; see `LeftByChecks`. */
  settle(cwd: string): Promise<void> {
    return this.left.settle(cwd);
  }

  /**
   * Runs the check and puts the folder back as it was, or else `settle` throws. With `reuse`, files
   * just checked are not checked again; without it they are, since an agent's turn can change what git
   * does not see.
   */
  async run(
    request: IntegrationCheckRequest,
    options: { reuse?: boolean } = {},
  ): Promise<CheckRunResult> {
    const { runId, cwd, command, signal } = request;
    const { git, checkRunner, folderSettings, restores, sleep, logger, onNotice } = this.deps;
    await this.settle(cwd);
    const tree = await git.snapshot(cwd);
    const kept = options.reuse === true ? this.previous(runId, tree, command) : null;
    if (kept !== null) return kept;
    const result = await runAndRestore(git, {
      cwd,
      scope: `team/${runId}/integration`,
      given: folderSettings.given(runId, cwd),
      work: () => checkRunner.run(cwd, command, signal),
      onReplaced: (note) => onNotice?.(runId, `Integration check: ${note}`),
      restores,
      left: this.left,
      signal,
      sleep,
      logger,
    });
    // A run that was cut short says nothing about the files.
    if (signal?.aborted !== true && result.timedOut !== true) {
      this.last.set(runId, { tree, command, result, confirmed: false });
      if (result.passed && this.blames.get(runId).length > 0) this.blames.set(runId, []);
    }
    return result;
  }

  /** The check the end of a run depends on: a failure is only believed when it was seen twice. */
  async runFinal(request: IntegrationCheckRequest): Promise<CheckRunResult> {
    return this.confirm(request, await this.run(request, { reuse: true }));
  }

  /**
   * Runs a check that just failed once more on the same files. When it passes now, that counts and
   * the run is told; when it fails again, that is the failure to act on. Never a third time.
   */
  private async confirm(
    request: IntegrationCheckRequest,
    first: CheckRunResult,
  ): Promise<CheckRunResult> {
    const { runId, cwd, signal } = request;
    const seen = this.last.get(runId);
    if (seen === undefined || seen.result !== first || seen.confirmed) return first;
    const isCancelled = (): boolean => signal?.aborted === true;
    if (isCancelled() || !deservesSecondRun(first, RERUN_WITHIN_MS.merge)) return first;
    const second = await this.run(request).catch((error: unknown) => {
      this.deps.logger.warn("could not run a failed check again", { runId, error });
      return null;
    });
    if (isCancelled()) return first;
    if (second?.passed === true) {
      this.deps.onNotice?.(runId, `Integration check: ${unsteadyCheckNotice(first, cwd)}`);
      return second;
    }
    const result = second === null || second.timedOut === true ? first : second;
    this.last.set(runId, { ...seen, result, confirmed: true });
    return result;
  }

  /**
   * Runs `merge`, then checks what it made. A failure the integration branch did not have before is
   * posted with the name of the task. Nothing is reverted, and a check that cannot run stops nothing.
   */
  async checkMerge<T extends { ok: boolean }>(
    request: MergeCheckRequest,
    merge: () => Promise<T>,
  ): Promise<T> {
    const before = await this.mergePoint(request.cwd);
    const outcome = await merge();
    if (!outcome.ok || before === null || request.signal.aborted) return outcome;
    try {
      await this.reportNewFailure(request, before);
    } catch (error) {
      if (!request.signal.aborted) {
        this.deps.logger.warn("could not check a merge", { runId: request.run.id, error });
      }
    }
    return outcome;
  }

  private previous(runId: string, tree: string, command: string): CheckRunResult | null {
    const last = this.last.get(runId);
    return last?.tree === tree && last.command === command ? last.result : null;
  }

  private async mergePoint(cwd: string): Promise<MergePoint | null> {
    try {
      const commit = await this.deps.git.headCommit(cwd);
      return commit === null ? null : { commit, tree: await this.deps.git.snapshot(cwd) };
    } catch (error) {
      this.deps.logger.warn("could not note where a merge starts", { cwd, error });
      return null;
    }
  }

  private async reportNewFailure(request: MergeCheckRequest, before: MergePoint): Promise<void> {
    const { run, cwd, command, signal } = request;
    if ((await this.deps.git.snapshot(cwd)) === before.tree) return;
    // Read before the next run replaces it.
    const earlier = this.previous(run.id, before.tree, command);
    const again = { runId: run.id, cwd, command, signal };
    let after = await this.run(again, { reuse: true });
    if (signal.aborted || after.passed || after.timedOut === true) return;
    if (earlier !== null && isSameFailure(earlier, after, cwd)) {
      const last = this.last.get(run.id);
      if (last !== undefined) this.last.set(run.id, { ...last, confirmed: true });
      return;
    }
    after = await this.confirm(again, after);
    if (signal.aborted || after.passed) return;
    const news = await whatIsNew(request, before.commit, earlier, after);
    if (news === null) return;
    const commit = await this.deps.git.headCommit(cwd);
    if (commit !== null) {
      const { taskId } = request;
      const others = this.blames.get(run.id).filter((blame) => blame.taskId !== taskId);
      this.blames.set(run.id, [...others, { taskId, from: before.commit, commit, news }]);
    }
    const quoted = checkOutputOf(after, QUOTED_CHECK_CHARS, [cwd]);
    this.deps.onNotice?.(
      run.id,
      `Task "${request.taskId}": merging it made the check \`${command}\` fail: ${news}. Nothing was reverted. ${outputLabel(quoted)}:\n${quoted.tail}`,
    );
  }
}

/** Whether two runs in one folder failed for the same reason. */
function isSameFailure(earlier: CheckRunResult, after: CheckRunResult, cwd: string): boolean {
  if (earlier.passed) return false;
  const cut = after.truncated === true || earlier.truncated === true;
  return failsTheSameWay(after.output ?? after.tail, earlier.output ?? earlier.tail, [cwd], cut);
}

/** What to say about a failing check after a merge; null when the failure was already there. */
async function whatIsNew(
  request: MergeCheckRequest,
  commit: string,
  earlier: CheckRunResult | null,
  after: CheckRunResult,
): Promise<string | null> {
  const { run, project, cwd, command, checks, signal } = request;
  const changed = "it was already failing before this merge, but not this way";
  if (earlier !== null) {
    if (earlier.passed) return "it passed before this merge";
    return isSameFailure(earlier, after, cwd) ? null : changed;
  }
  const output = after.output ?? after.tail;
  const failed = { command, output, truncated: after.truncated, folder: cwd, commit };
  const compared = await checks.compareWithBase(run, project, failed, signal);
  if (compared === null) return "whether it already failed before this merge could not be told";
  if (compared.base.passed) return "it passed before this merge";
  return compared.sameFailure ? null : changed;
}
