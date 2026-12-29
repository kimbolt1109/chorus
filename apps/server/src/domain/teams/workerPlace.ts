import {
  clampPermissionMode,
  type ModelRef,
  type Project,
  type TeamRun,
  type TeamTask,
} from "@chorus/core";

import type { Store } from "@/domain/persistence/store.js";

import type { TeamPersistence } from "./teamPersistence.js";
import type { TeamSessionPool } from "./teamSessionPool.js";

type OpenedThread = ReturnType<TeamSessionPool["openAgentThread"]>;

export interface WorkerPlace {
  opened: OpenedThread;
  worktree: { path: string; branch: string; baseRef: string };
  /** Whether the folder already holds work of an earlier attempt. */
  continued: boolean;
  /** Whether this is the session that a usage limit cut off. */
  resumed: boolean;
}

export interface WorkerPlaceDeps {
  store: Pick<Store, "getThread">;
  persistence: TeamPersistence;
  pool: TeamSessionPool;
}

/** Whether the session a usage limit cut off is still there. Its owner may have deleted it. */
export function canReopen(store: Pick<Store, "getThread">, task: TeamTask): boolean {
  return cutOffThread(store, task)?.worktree != null;
}

/** The session a usage limit cut off, for the same account to go on in; null when there is none. */
export function reopenCutOff(
  { store, pool }: Pick<WorkerPlaceDeps, "store" | "pool">,
  run: TeamRun,
  task: TeamTask,
): WorkerPlace | null {
  const thread = cutOffThread(store, task);
  if (thread === null || thread.worktree === null) return null;
  const mcp = pool.mcpForThread({
    runId: run.id,
    taskId: task.id,
    threadId: thread.id,
    role: "worker",
    label: thread.title,
  });
  const { worktree } = thread;
  return { opened: { thread, ...mcp }, worktree, continued: true, resumed: true };
}

function cutOffThread(store: Pick<Store, "getThread">, task: TeamTask) {
  return task.cutOffThreadId === undefined ? null : store.getThread(task.cutOffThreadId);
}

/** A folder and a session for a task's only worker; null when the run was stopped meanwhile. */
export async function openWorkerPlace(
  deps: WorkerPlaceDeps,
  { run, project, task }: { run: TeamRun; project: Project; task: TeamTask },
  assignee: ModelRef,
  opts: { dirSuffix: string; branchTag: string; title: string; signal: AbortSignal },
): Promise<WorkerPlace | null> {
  const { persistence, pool } = deps;
  const cutOff = reopenCutOff(deps, run, task);
  if (cutOff !== null) return cutOff;
  const { continued, ...worktree } = await pool.createWorkerWorktree(
    run,
    project,
    task,
    opts.dirSuffix,
    opts.branchTag,
  );
  if (opts.signal.aborted) {
    await pool.removeWorktreeSafely(project.path, worktree.path);
    return null;
  }
  const opened = pool.openAgentThread({
    runId: run.id,
    projectId: project.id,
    taskId: task.id,
    role: "worker",
    title: opts.title,
    modelRef: assignee,
    mode: clampPermissionMode("full", project.defaultMode),
    worktree,
  });
  persistence.updateTask(run.id, task.id, (current) => ({
    ...current,
    workerThreadIds: [...current.workerThreadIds, opened.thread.id],
  }));
  return { opened, worktree, continued: continued === true, resumed: false };
}
