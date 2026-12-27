import {
  agentsWithMode,
  clampPermissionMode,
  pickAssignee,
  withoutReserve,
  type McpServerSpec,
  type ModelRef,
  type Project,
  type TeamRun,
} from "@chorus/core";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import type { ProviderRegistryPort } from "@/domain/providers/providerPorts.js";
import type { TeamTurnOutcome, ThreadServicePort } from "@/domain/threads/threadPorts.js";

import { changedAgentSettings, runLoadsEnvFile } from "./agentSettings.js";
import { buildRoutingContext, type AccountStates } from "./teamPersistence.js";

export interface IntegrationAgentDeps {
  git: WorkspaceGit;
  threads: ThreadServicePort;
  providers: ProviderRegistryPort;
  accounts?: AccountStates;
  prepareAgentMcp?: (binding: {
    runId: string;
    taskId: string | null;
    threadId: string;
    role: "resolver" | "fixer";
    label: string;
  }) => { mcpServers?: McpServerSpec[]; revoke: () => void };
}

export interface IntegrationAgentTurn {
  run: TeamRun;
  project: Project;
  taskId: string | null;
  role: "resolver" | "fixer";
  title: string;
  worktreePath: string;
  /** The files as they were before the turn: a commit or a tree. */
  from: string;
  /** Who may do the work, best first. */
  prefs: readonly ModelRef[];
  prompt: string;
  signal?: AbortSignal;
}

export interface IntegrationAgentWork {
  outcome: TeamTurnOutcome;
  /** Who did it, so that someone else can be asked about the result. */
  author: ModelRef;
  /**
   * The agent settings it changed. Nobody reads them before the next agents of the run would load
   * them, so with any the work is not to be kept, and the folder has to be made again: git does not
   * take out the ones it ignores.
   */
  settings: string[];
}

/**
 * One turn of a resolver or fixer: a thread of its own in the integration folder, closed again
 * afterwards.
 */
export async function runIntegrationAgent(
  deps: IntegrationAgentDeps,
  input: IntegrationAgentTurn,
): Promise<IntegrationAgentWork> {
  const author = pickHelperModel(deps, input);
  const head = (await deps.git.headCommit(input.worktreePath)) ?? input.run.baseRef ?? "HEAD";
  const thread = deps.threads.createTeamThread({
    projectId: input.project.id,
    profileId: author.profileId,
    model: { model: author.model, effort: author.effort },
    mode: clampPermissionMode("full", input.project.defaultMode),
    title: input.title,
    worktree: {
      path: input.worktreePath,
      branch: input.run.integrationBranch ?? "HEAD",
      baseRef: head,
    },
    team: { runId: input.run.id, taskId: input.taskId, role: input.role },
  });
  const mcp = deps.prepareAgentMcp?.({
    runId: input.run.id,
    taskId: input.taskId,
    threadId: thread.id,
    role: input.role,
    label: thread.title,
  });
  let outcome: TeamTurnOutcome;
  try {
    outcome = await deps.threads.runTeamTurn(
      thread.id,
      { text: input.prompt, attachments: [] },
      { mcpServers: mcp?.mcpServers, signal: input.signal },
    );
  } finally {
    mcp?.revoke();
    await deps.threads.closeThreadSession(thread.id).catch(() => undefined);
  }
  const envFile = runLoadsEnvFile(deps.providers, input.run, null);
  const { worktreePath, from } = input;
  const settings = await changedAgentSettings(deps.git, worktreePath, from, { envFile });
  return { outcome, author, settings };
}

function pickHelperModel(
  { providers, accounts }: Pick<IntegrationAgentDeps, "providers" | "accounts">,
  { run, project, prefs }: Pick<IntegrationAgentTurn, "run" | "project" | "prefs">,
): ModelRef {
  const routing = withoutReserve(
    buildRoutingContext({
      entries: providers.listEntries(),
      now: Date.now(),
      options: run.options,
      workerMode: project.defaultMode,
      accounts,
    }),
  );
  const able = agentsWithMode([...prefs], routing.workerMode, routing);
  return pickAssignee(able, routing) ?? able[0] ?? prefs[0] ?? run.options.conductor;
}
