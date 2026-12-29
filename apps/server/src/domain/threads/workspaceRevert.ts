import { AppError, ConflictError, NotFoundError, type Thread } from "@chorus/core";

import type { RestoreResult, WorkspaceGit } from "@/domain/git/workspaceGit.js";
import type { Store } from "@/domain/persistence/store.js";
import type { ProjectServicePort } from "@/domain/projects/projectPorts.js";
import type { StoreWrites } from "@/domain/streams/unitOfWork.js";

import { recordFileRestore } from "./fileRestore.js";
import type { FolderRestores } from "./folderRestores.js";
import { requireIdle, type ChatWork } from "./idleGuard.js";
import { withoutStop } from "./sessionNotices.js";

const CHECKPOINT_PREFIX = "refs/chorus/checkpoints/";
const ACTION = "putting the files back";

export interface WorkspaceRevertDeps {
  store: Store;
  /** Must not refuse a write: what it is given is about files that have changed already. */
  unitOfWork: StoreWrites;
  projects: Pick<ProjectServicePort, "resolveCwd">;
  git: Pick<WorkspaceGit, "createCheckpoint" | "restoreCheckpoint">;
  restores: FolderRestores;
  work: ChatWork & {
    /** Every chat with a turn or an agent at work. */
    chatsAtWork: () => string[];
  };
  clock: () => string;
  newId: () => string;
}

/**
 * Puts the files of a chat back to where one of its turns began. That takes away whatever was done
 * in the folder since, by whomever, so a copy of it is made first and named in the chat; without that
 * copy nothing is changed.
 */
export async function revertWorkspace(
  deps: WorkspaceRevertDeps,
  thread: Thread,
  runId: string,
): Promise<void> {
  requireIdle(thread, deps.work, ACTION);
  const run = deps.store.getRun(runId);
  if (run === null || run.threadId !== thread.id) throw new NotFoundError("Run", runId);
  if (run.checkpointRef === null) {
    throw new ConflictError(`Run "${runId}" has no git checkpoint to revert to`);
  }
  const cwd = deps.projects.resolveCwd(thread.projectId, thread.id);
  const checkpoint = run.checkpointRef.startsWith(CHECKPOINT_PREFIX)
    ? run.checkpointRef.slice(CHECKPOINT_PREFIX.length)
    : run.checkpointRef;
  await deps.restores.run(cwd, async () => {
    // Asked again: a turn waits for this restore only when it begins after this point.
    requireIdle(thread, deps.work, ACTION);
    const last = deps.store.listRuns(thread.id, { limit: 1 })[0] ?? run;
    await refuseWhileOthersWork(deps, thread, cwd);
    const copy = await deps.git.createCheckpoint(
      cwd,
      `${thread.id}/before-revert-${deps.newId()}`,
      `the files before they were put back to turn ${run.ordinal}`,
      { beforeRestoring: checkpoint },
    );
    let links: RestoreResult;
    try {
      links = await deps.git.restoreCheckpoint(cwd, checkpoint);
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      recordFileRestore(deps, run, last, copy, { brokeOff: why });
      throw new AppError(
        error instanceof AppError ? error.code : "internal",
        `${withoutStop(why)}. Some files may have changed. A copy of them as they were is in commit ${copy.slice(0, 12)}.`,
        { cause: error },
      );
    }
    recordFileRestore(deps, run, last, copy, links);
  });
}

/** A restore covers the whole repository, so chats in other folders of it count as well. */
async function refuseWhileOthersWork(
  deps: WorkspaceRevertDeps,
  thread: Thread,
  cwd: string,
): Promise<void> {
  const others = deps.work.chatsAtWork().filter((id) => id !== thread.id);
  if (others.length === 0) return;
  const repository = await deps.restores.repositoryOf(cwd);
  const names: string[] = [];
  for (const id of others) {
    const other = deps.store.getThread(id);
    const folder = other === null ? null : folderOf(deps, other);
    if (other === null || folder === null) continue;
    if ((await deps.restores.repositoryOf(folder)) === repository) {
      names.push(`"${other.title.trim() || "Untitled thread"}"`);
    }
  }
  if (names.length === 0) return;
  throw new ConflictError(
    names.length === 1
      ? `The chat ${names[0]} is at work in the same files, and what it did there would be undone. Wait for it, or stop it, before ${ACTION}.`
      : `The chats ${names.join(", ")} are at work in the same files, and what they did there would be undone. Wait for them, or stop them, before ${ACTION}.`,
  );
}

/** Null for a chat whose project is gone: it has no folder left to work in. */
function folderOf({ projects }: WorkspaceRevertDeps, thread: Thread): string | null {
  try {
    return projects.resolveCwd(thread.projectId, thread.id);
  } catch {
    return null;
  }
}
