import { filesOfTask, type MergedTask, type TeamTask, type WorkerPromptInput } from "@chorus/core";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";

export type MergedWork = Pick<WorkerPromptInput, "dependencies" | "alsoMerged">;

/**
 * The work of a run a task's worker finds in its folder: what its dependencies did, and one entry
 * for each other task that is merged there. Without a folder only the dependencies are named.
 */
export async function mergedWorkFor(
  git: Pick<WorkspaceGit, "isAncestor">,
  tasks: readonly TeamTask[],
  task: TeamTask,
  cwd: string | null,
): Promise<MergedWork> {
  const { dependsOn } = task.planned;
  const byId = new Map(tasks.map((entry) => [entry.planned.id, entry]));
  const dependencies = dependsOn.flatMap((id) => {
    const dep = byId.get(id);
    if (dep === undefined) return [];
    const { title } = dep.planned;
    const summary = dep.result?.summary ?? `(${dep.status})`;
    const files = filesOfTask(dep);
    return [{ id, title, summary, files, ...(dep.status === "skipped" ? { skipped: true } : {}) }];
  });

  if (cwd === null) return { dependencies };
  const alsoMerged: MergedTask[] = [];
  const others = tasks
    .filter(({ id, status, planned }) => {
      return status === "merged" && id !== task.id && !dependsOn.includes(planned.id);
    })
    .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
  for (const other of others) {
    const files = filesOfTask(other);
    const commit = other.reviewedCommit ?? other.branch;
    if (files.total === 0 || commit === null) continue;
    // The folder can be older than the merge: a retry goes on in the one it had.
    if (!(await git.isAncestor(cwd, commit, "HEAD"))) continue;
    alsoMerged.push({ id: other.planned.id, title: other.planned.title, files });
  }
  return { dependencies, alsoMerged };
}
