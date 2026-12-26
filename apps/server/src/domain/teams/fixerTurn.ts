import { ConflictError, type Project, type TeamRun, type TeamTask } from "@chorus/core";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";

import type { HeldTestChange, HelperChange } from "./heldTestChanges.js";
import type { HelperTurns } from "./helperTurns.js";
import { runIntegrationAgent, type IntegrationAgentDeps } from "./integrationAgent.js";
import type { CheckRunResult } from "./teamPorts.js";
import { buildFixerPrompt } from "./teamPrompts.js";

export interface FixerTurnDeps extends IntegrationAgentDeps {
  turns: HelperTurns;
  holdTestChanges: (change: HelperChange) => Promise<HeldTestChange | null>;
}

export interface FixerTurnInput {
  run: TeamRun;
  project: Project;
  tasks: readonly TeamTask[];
  /** The failing check the fixer is asked about. */
  failed: CheckRunResult;
  attempt: number;
  maxAttempts: number;
  /** The run's integration folder. */
  cwd: string;
  signal?: AbortSignal;
}

export interface FixerTurn {
  /** It completed, so its change was examined and committed. Otherwise nothing of it is left. */
  finished: boolean;
  /** Set when the change weakened the tests. */
  held: HeldTestChange | null;
}

/** One attempt of the integration fixer: what it changes is committed only if it sees it through. */
export async function runFixerTurn(deps: FixerTurnDeps, input: FixerTurnInput): Promise<FixerTurn> {
  const { run, project, failed, attempt, cwd, signal } = input;
  const from = await deps.turns.begin(run.id, cwd);
  try {
    const { outcome, author } = await runIntegrationAgent(deps, {
      run,
      project,
      taskId: null,
      role: "fixer",
      title: `Integration fixer #${attempt}`,
      worktreePath: cwd,
      prefs: [...run.options.routing.hard, ...run.options.routing.medium, run.options.conductor],
      prompt: buildFixerPrompt({
        goal: run.goal,
        tasks: input.tasks,
        checkOutput: { command: failed.command, passed: false, tail: failed.tail },
        exitCode: failed.exitCode,
        attempt,
        maxAttempts: input.maxAttempts,
      }),
      signal,
    });
    if (outcome.status !== "completed" || signal?.aborted === true) {
      return { finished: false, held: null };
    }
    const change = { run, project, task: null, helper: "fixer" as const, author, signal };
    const held = await deps.holdTestChanges({ ...change, cwd, from });
    await commitIfDirty(deps.git, cwd, `team(${run.id}): integration fix attempt ${attempt}`);
    deps.turns.keep(run.id);
    return { finished: true, held };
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
