import type { ModelRef, SpecialistRole, TeamTask, WriteBoundary } from "@chorus/core";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";

import type { HandoffRecorderPort, HandoffTicket, TeamHandoffRequest } from "./teamPorts.js";

type TaskKind = TeamTask["planned"]["kind"];

/** Records nothing: the recorder a team service uses until GrokBot is wired in. */
export const NOOP_HANDOFF_TICKET: HandoffTicket = { complete: () => Promise.resolve() };
export const NOOP_HANDOFF_RECORDER: HandoffRecorderPort = { open: () => NOOP_HANDOFF_TICKET };

/** A coder works in its own worktree and may not touch git's own files. */
export function worktreeBoundary(): WriteBoundary {
  return { mode: "isolated_worktree", allowedPaths: [], forbiddenPaths: [".git/"] };
}

/** Reviewers and judges only read; any changed path is a violation. */
export function readOnlyBoundary(): WriteBoundary {
  return { mode: "read_only", allowedPaths: [], forbiddenPaths: [] };
}

const ROLE_BY_KIND: Record<TaskKind, SpecialistRole> = {
  implement: "coder",
  research: "thinker",
  test: "verifier",
  docs: "voice",
};

/** A worker that writes in its own worktree; `kind` overrides the task's for a pipeline stage. */
export function workerHandoff(
  task: TeamTask,
  assignee: ModelRef | null,
  objective: string,
  kind: TaskKind = task.planned.kind,
): TeamHandoffRequest {
  return {
    toRole: ROLE_BY_KIND[kind],
    assignee,
    objective,
    acceptanceChecks: task.planned.acceptance,
    writeBoundary: worktreeBoundary(),
  };
}

/** A reviewer, judge or proposal writer that must leave the files alone. */
export function readOnlyHandoff(
  task: TeamTask,
  assignee: ModelRef,
  toRole: SpecialistRole,
  objective: string,
): TeamHandoffRequest {
  return {
    toRole,
    assignee,
    objective,
    acceptanceChecks: task.planned.acceptance,
    writeBoundary: readOnlyBoundary(),
  };
}

/** Repo-relative paths that differ between `ref` and the working tree at `cwd`, renames included. */
export async function pathsChangedSince(
  git: WorkspaceGit,
  cwd: string,
  ref: string,
): Promise<string[]> {
  const diff = await git.diff(cwd, ref, "worktree", { maxFileBytes: 0, maxTotalBytes: 0 });
  return diff.files.flatMap((file) =>
    file.oldPath !== undefined && file.oldPath !== file.path
      ? [file.oldPath, file.path]
      : [file.path],
  );
}

/** Where a specialist's changes are measured; null when it has no worktree to measure. */
export interface ChangeScope {
  cwd: string;
  ref: string;
}

/** Completes `ticket` with the paths changed in `scope` since its ref. */
export function completeWithChanges(
  ticket: HandoffTicket,
  git: WorkspaceGit,
  scope: ChangeScope | null,
): Promise<void> {
  return ticket.complete(async () =>
    scope === null ? [] : pathsChangedSince(git, scope.cwd, scope.ref),
  );
}
