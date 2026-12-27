import { ConflictError, type ProviderEntry } from "@chorus/core";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import type { StoreReader } from "@/domain/persistence/store.js";
import type { ProviderRegistryPort } from "@/domain/providers/providerPorts.js";
import type { ThreadServicePort } from "@/domain/threads/threadPorts.js";

import { changedAgentSettings, settingsChangedReason } from "./agentSettings.js";
import { overrideTeamTurns } from "./teamTurnOverride.js";

export interface TaskFolder {
  path: string;
  branch: string;
  baseRef: string;
}

/** The folder's agent settings changed, so no agent opens there again. The message is for the owner. */
export class FolderRefusedError extends ConflictError {
  constructor(
    message: string,
    readonly files: readonly string[],
  ) {
    super(message);
  }
}

/**
 * Throws when the agent settings in the folder differ from the commit its work started from: another
 * agent of the run can have had its worker write there at any time. `stopped` says what does not
 * happen then.
 */
export async function assertSafeToOpen(
  git: WorkspaceGit,
  folder: TaskFolder | null,
  readsEnvFile: boolean,
  stopped: string,
): Promise<void> {
  if (folder === null) return;
  const { path, branch, baseRef } = folder;
  const edited = await changedAgentSettings(git, path, baseRef, { envFile: readsEnvFile });
  if (edited.length > 0) throw new FolderRefusedError(refusal(edited, branch, stopped), edited);
}

/** Why the folder's settings stop the task, and what its owner can do; null when they do not. */
export async function refusalOf(
  git: WorkspaceGit,
  { path, branch, baseRef }: TaskFolder,
  envFile: boolean,
  stopped: string,
): Promise<string | null> {
  const edited = await changedAgentSettings(git, path, baseRef, { envFile });
  return edited.length === 0 ? null : refusal(edited, branch, stopped);
}

function refusal(edited: readonly string[], branch: string, stopped: string): string {
  return `${settingsChangedReason(edited)}, so ${stopped}. Read those files, then merge branch ${branch} yourself, or retry the task to start it over`;
}

export interface FolderGuardDeps {
  git: WorkspaceGit;
  store: Pick<StoreReader, "getThread">;
  providers: Pick<ProviderRegistryPort, "getEntry">;
}

/** Whether the CLI is started for every message, also in a session that is open. */
function startsForEveryTurn(entry: ProviderEntry | null): boolean {
  return entry?.profile.kind === "tui" || entry?.capabilities.forgetsBetweenTurns === true;
}

/**
 * The same thread service, except that no team turn starts in a folder whose agent settings changed.
 * A turn can start a CLI, which loads them: the first one in a folder that holds earlier work, one
 * that is tried again after a failure, or one that wakes an agent at rest. A worker that is asked
 * for a better answer in the session it has open loads nothing, so it may give one.
 */
export function guardTaskFolders(
  threads: ThreadServicePort,
  { git, store, providers }: FolderGuardDeps,
): ThreadServicePort {
  return overrideTeamTurns(threads, async (threadId, input, options) => {
    const thread = store.getThread(threadId);
    if (thread === null) return threads.runTeamTurn(threadId, input, options);
    const entry = providers.getEntry(thread.profileId);
    const readsEnvFile = entry?.capabilities.readsProjectEnvFile === true;
    const look = () =>
      assertSafeToOpen(git, thread.worktree, readsEnvFile, "no agent was started there");
    const isInSession =
      options?.isFollowUp === true &&
      !startsForEveryTurn(entry) &&
      threads.listActiveSessions().some(({ id }) => id === threadId);
    if (isInSession) {
      return threads.runTeamTurn(threadId, input, { ...options, beforeOpen: look });
    }
    await look();
    return threads.runTeamTurn(threadId, input, options);
  });
}
