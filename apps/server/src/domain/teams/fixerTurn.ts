import {
  ConflictError,
  type MergeBlame,
  type Project,
  type TeamRun,
  type TeamTask,
} from "@chorus/core";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";

import { settingsChangedReason } from "./agentSettings.js";
import { checkOutputOf, FULL_CHECK_CHARS } from "./checkOutputs.js";
import type { HeldTestChange, HelperChange } from "./heldTestChanges.js";
import type { HelperTurns } from "./helperTurns.js";
import { runIntegrationAgent, type IntegrationAgentDeps } from "./integrationAgent.js";
import { nameFiles } from "./taskFolders.js";
import type { CheckRunResult } from "./teamPorts.js";
import { buildFixerPrompt, type FixerAttempt } from "./teamPrompts.js";

export interface FixerTurnDeps extends IntegrationAgentDeps {
  turns: HelperTurns;
  holdTestChanges: (change: HelperChange) => Promise<HeldTestChange | null>;
  /** Whether what is committed in the folder is on the run's branch, with all of `from` in it. */
  isOnRunBranch: (cwd: string, from: string) => Promise<boolean>;
  onNotice?: (runId: string, text: string) => void;
}

export interface FixerTurnInput {
  run: TeamRun;
  project: Project;
  tasks: readonly TeamTask[];
  /** The merges that broke the check, oldest first; empty when none is known. */
  brokenBy: readonly MergeBlame[];
  /** The fixer before this one; null for the first. */
  previous: FixerAttempt | null;
  /** The failing check the fixer is asked about. */
  failed: CheckRunResult;
  attempt: number;
  maxAttempts: number;
  /** The run's integration folder. */
  cwd: string;
  signal?: AbortSignal;
}

export interface FixerTurn {
  /**
   * "kept": its change was examined and committed. "off_branch": it finished, but left its change
   * somewhere else than on the run's branch. "settings": it changed agent settings, and the folder
   * has to be made again. Unless it is kept, nothing of the change is left.
   */
  outcome: "kept" | "off_branch" | "settings" | "unfinished";
  /** Set when the change weakened the tests. */
  held: HeldTestChange | null;
  /** The fixer's final words. */
  reply: string;
}

/** One attempt of the integration fixer: what it changes is committed only if it sees it through. */
export async function runFixerTurn(deps: FixerTurnDeps, input: FixerTurnInput): Promise<FixerTurn> {
  const { run, project, failed, attempt, cwd, signal } = input;
  const from = await deps.turns.begin(run.id, cwd);
  try {
    const {
      outcome: turn,
      author,
      settings,
      refused,
    } = await runIntegrationAgent(deps, {
      run,
      project,
      taskId: null,
      role: "fixer",
      title: `Integration fixer #${attempt}`,
      worktreePath: cwd,
      from,
      prefs: [...run.options.routing.hard, ...run.options.routing.medium, run.options.conductor],
      prompt: buildFixerPrompt({
        goal: run.goal,
        tasks: input.tasks,
        brokenBy: input.brokenBy,
        previous: input.previous,
        checkOutput: checkOutputOf(failed, FULL_CHECK_CHARS, [cwd]),
        exitCode: failed.exitCode,
        attempt,
        maxAttempts: input.maxAttempts,
      }),
      signal,
    });
    const reply = turn.finalText;
    if (settings.length > 0) {
      const why = `Integration fixer ${attempt} changed agent settings (${nameFiles(settings)}), which nobody has read, so the attempt counts as failed and the change was taken out again.`;
      // Of files that git ignores nothing is discarded, and the owner has to know all the same.
      if (!(await deps.turns.discard(run, project.path, why))) deps.onNotice?.(run.id, why);
      return { outcome: "settings", held: null, reply };
    }
    if (refused.length > 0) {
      const why = settingsChangedReason(refused, "integration folder");
      deps.onNotice?.(run.id, `Integration fixer ${attempt} was not started: ${why}.`);
    }
    if (turn.status !== "completed" || signal?.aborted === true) {
      return { outcome: "unfinished", held: null, reply };
    }
    const { git } = deps;
    const isElsewhere = (await git.branches(cwd)).current !== run.integrationBranch;
    // Never a commit on a branch that is not the run's: it may be one of the owner's.
    if (!isElsewhere) {
      await commitIfDirty(git, cwd, `team(${run.id}): integration fix attempt ${attempt}`);
    }
    const isLoose = isElsewhere && (await git.uncommittedPaths(cwd)).length > 0;
    if (isLoose || !(await deps.isOnRunBranch(cwd, from))) {
      const why = `Integration fixer ${attempt} did not leave its change on ${run.integrationBranch}, so the attempt counts as failed and the change was taken out again.`;
      await deps.turns.discard(run, project.path, why);
      return { outcome: "off_branch", held: null, reply };
    }
    const change = { run, project, task: null, helper: "fixer" as const, author, signal };
    const held = await deps.holdTestChanges({ ...change, cwd, from });
    deps.turns.keep(run.id);
    return { outcome: "kept", held, reply };
  } finally {
    await deps.turns.discard(run, project.path);
  }
}

async function commitIfDirty(git: WorkspaceGit, cwd: string, message: string): Promise<void> {
  try {
    await git.commitAll(cwd, message);
  } catch (error) {
    if (error instanceof ConflictError) return;
    throw error;
  }
}
