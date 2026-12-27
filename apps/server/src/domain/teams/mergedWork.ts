import { filesOfTask, type TeamTask, type WorkerPromptInput } from "@chorus/core";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";

export type MergedWork = Pick<WorkerPromptInput, "dependencies" | "alsoMerged">;

/**
 * The work of a run a task's worker finds in its folder: what its dependencies did, and one entry
 * for each other task that is merged there. Without a folder only the dependencies are named.
 */
export async function mergedWorkFor(
  git: Pick<WorkspaceGit, "commitsIn">,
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
  const others = tasks
    .filter(({ id, status, planned }) => {
      return status === "merged" && id !== task.id && !dependsOn.includes(planned.id);
    })
    .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))
    .flatMap((other) => {
      const files = filesOfTask(other);
      const commit = other.reviewedCommit ?? other.branch;
      if (files.total === 0 || commit === null) return [];
      return [{ commit, merged: { id: other.planned.id, title: other.planned.title, files } }];
    });
  if (others.length === 0) return { dependencies, alsoMerged: [] };
  // The folder can be older than the merge: a retry goes on in the one it had.
  const commits = others.map(({ commit }) => commit);
  const there = new Set(await git.commitsIn(cwd, commits, "HEAD"));
  const alsoMerged = others.filter(({ commit }) => there.has(commit)).map(({ merged }) => merged);
  return { dependencies, alsoMerged };
}
