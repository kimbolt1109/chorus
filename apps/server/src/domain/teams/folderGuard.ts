import { ConflictError, type ProviderEntry } from "@chorus/core";

import type { StoreReader } from "@/domain/persistence/store.js";
import type { ProviderRegistryPort } from "@/domain/providers/providerPorts.js";
import type { ThreadServicePort } from "@/domain/threads/threadPorts.js";

import { settingsChangedReason } from "./agentSettings.js";
import type { FolderSettings } from "./folderSettings.js";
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
 * Throws when somebody wrote in the agent settings of the folder since its work started: another
 * agent of the run can have had its worker write there at any time. `stopped` says what does not
 * happen then.
 */
export async function assertSafeToOpen(
  settings: Pick<FolderSettings, "changed">,
  runId: string | null,
  folder: TaskFolder | null,
  readsEnvFile: boolean,
  stopped: string,
): Promise<void> {
  if (folder === null) return;
  const edited = await settings.changed(runId, folder, readsEnvFile);
  if (edited.length > 0) {
    throw new FolderRefusedError(refusal(edited, folder.branch, stopped), edited);
  }
}

/** Why the folder's settings stop the task, and what its owner can do; null when they do not. */
export async function refusalOf(
  settings: Pick<FolderSettings, "changed">,
  runId: string,
  folder: TaskFolder,
  envFile: boolean,
  stopped: string,
): Promise<string | null> {
  const edited = await settings.changed(runId, folder, envFile);
  return edited.length === 0 ? null : refusal(edited, folder.branch, stopped);
}

function refusal(edited: readonly string[], branch: string, stopped: string): string {
  return `${settingsChangedReason(edited)}, so ${stopped}. Read those files, then merge branch ${branch} yourself, or retry the task to start it over`;
}

export interface FolderGuardDeps {
  folderSettings: Pick<FolderSettings, "changed">;
  store: Pick<StoreReader, "getThread">;
  providers: Pick<ProviderRegistryPort, "getEntry">;
}

/**
 * Whether an agent of the run has its CLI open, and with it the programs it started. The conductor
 * does not count: it reads the owner's own folder, and is open before any folder of the run is made.
 */
export function isWorkerOpen(
  {
    threads,
    store,
  }: Pick<FolderGuardDeps, "store"> & {
    threads: Pick<ThreadServicePort, "listActiveSessions">;
  },
  runId: string,
): boolean {
  return threads.listActiveSessions().some(({ id }) => {
    const seat = store.getThread(id)?.team;
    return seat?.runId === runId && seat.role !== "conductor";
  });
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
  { folderSettings, store, providers }: FolderGuardDeps,
): ThreadServicePort {
  return overrideTeamTurns(threads, async (threadId, input, options) => {
    const thread = store.getThread(threadId);
    if (thread === null) return threads.runTeamTurn(threadId, input, options);
    const entry = providers.getEntry(thread.profileId);
    const readsEnvFile = entry?.capabilities.readsProjectEnvFile === true;
    const runId = thread.team?.runId ?? null;
    const stopped = "no agent was started there";
    const look = () =>
      assertSafeToOpen(folderSettings, runId, thread.worktree, readsEnvFile, stopped);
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
