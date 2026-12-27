import { failsTheSameWay, outputLabel, type Project, type TeamRun } from "@chorus/core";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import type { Logger } from "@/lib/logger.js";

import { checkOutputOf } from "./checkOutputs.js";
import { runAndRestore } from "./checkRestore.js";
import type { TeamChecks } from "./teamChecks.js";
import type { CheckCommandRunner, CheckRunResult } from "./teamPorts.js";

/** A notice quotes this much of a failing check. */
const QUOTED_CHECK_CHARS = 1_000;

export interface IntegrationCheckDeps {
  git: WorkspaceGit;
  checkRunner: CheckCommandRunner;
  logger: Logger;
  onNotice?: (runId: string, text: string) => void;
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

  constructor(private readonly deps: IntegrationCheckDeps) {}

  /**
   * Runs the check and puts the folder back as it was. With `reuse`, files just checked are not
   * checked again; without it they are, since an agent's turn can change what git does not see.
   */
  async run(
    request: IntegrationCheckRequest,
    options: { reuse?: boolean } = {},
  ): Promise<CheckRunResult> {
    const { runId, cwd, command, signal } = request;
    const { git, checkRunner, logger, onNotice } = this.deps;
    const tree = await git.snapshot(cwd);
    const kept = options.reuse === true ? this.previous(runId, tree, command) : null;
    if (kept !== null) return kept;
    const result = await runAndRestore(git, {
      cwd,
      scope: `team/${runId}/integration`,
      work: () => checkRunner.run(cwd, command, signal),
      onReplaced: (note) => onNotice?.(runId, `Integration check: ${note}`),
      logger,
    });
    // A run that was cut short says nothing about the files.
    if (signal?.aborted !== true && result.timedOut !== true) {
      this.last.set(runId, { tree, command, result });
    }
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
    const after = await this.run({ runId: run.id, cwd, command, signal }, { reuse: true });
    if (signal.aborted || after.passed || after.timedOut === true) return;
    const news = await whatIsNew(request, before.commit, earlier, after);
    if (news === null) return;
    const quoted = checkOutputOf(after, QUOTED_CHECK_CHARS, [cwd]);
    this.deps.onNotice?.(
      run.id,
      `Task "${request.taskId}": merging it made the check \`${command}\` fail: ${news}. Nothing was reverted. ${outputLabel(quoted)}:\n${quoted.tail}`,
    );
  }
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
  const output = after.output ?? after.tail;
  if (earlier !== null) {
    if (earlier.passed) return "it passed before this merge";
    const cut = after.truncated === true || earlier.truncated === true;
    const before = earlier.output ?? earlier.tail;
    return failsTheSameWay(output, before, [cwd], cut) ? null : changed;
  }
  const failed = { command, output, truncated: after.truncated, folder: cwd, commit };
  const compared = await checks.compareWithBase(run, project, failed, signal);
  if (compared === null) return "whether it already failed before this merge could not be told";
  if (compared.base.passed) return "it passed before this merge";
  return compared.sameFailure ? null : changed;
}
