import type { BaseCheck, Diff, Project, TeamRun, TeamTask } from "@chorus/core";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";

import type { TeamChecks } from "./teamChecks.js";

/** Shared between the candidates of one judge prompt, so more attempts do not mean a longer one. */
const DIFF_BUDGET_BYTES = 48_000;
/** One generated file must not crowd out the rest of a change. */
const FILE_DIFF_BYTES = 8_000;

export interface CandidateEvidence {
  /** False when the attempt left no change. */
  changed: boolean;
  diff: string;
  /** Uriel's run of the check on this attempt; null when there was none. */
  check: BaseCheck | null;
}

export interface JudgeEvidence {
  byLabel: ReadonlyMap<string, CandidateEvidence>;
  /** True when no candidate passed the check and the base commit does not either. */
  failingBefore: boolean;
}

export const NO_EVIDENCE: JudgeEvidence = { byLabel: new Map(), failingBefore: false };

export interface EvidenceSource {
  label: string;
  worktreePath: string | null;
  baseRef: string | null;
}

/** The patches of one change, naming anything that had to be left out. */
export function renderDiff(diff: Diff): string {
  return diff.files
    .map((file) => {
      if (file.binary) return `(${file.path} is a binary file: ${file.kind})\n`;
      if (!file.truncated) return file.patch;
      return file.patch === ""
        ? `(${file.path} is left out: over the size limit)\n`
        : `${file.patch}(${file.path} is cut here: over the size limit)\n`;
    })
    .join("");
}

/**
 * What Uriel can see of each attempt for itself: the change in git and the run's check, one
 * candidate at a time so that two suites never run at once.
 */
export async function gatherEvidence(
  deps: { git: WorkspaceGit; checks: TeamChecks },
  run: TeamRun,
  project: Project,
  task: TeamTask,
  candidates: readonly EvidenceSource[],
  signal: AbortSignal,
): Promise<JudgeEvidence> {
  const command = deps.checks.commandFor(run, project);
  const maxTotalBytes = Math.floor(DIFF_BUDGET_BYTES / Math.max(1, candidates.length));
  const byLabel = new Map<string, CandidateEvidence>();
  for (const { label, worktreePath, baseRef } of candidates) {
    if (worktreePath === null || baseRef === null || signal.aborted) continue;
    const diff = await deps.git.diff(worktreePath, baseRef, "HEAD", {
      maxFileBytes: FILE_DIFF_BYTES,
      maxTotalBytes,
    });
    const check =
      command === null
        ? null
        : await deps.checks.runIn(
            run,
            {
              cwd: worktreePath,
              scope: `team/${run.id}/${task.id}-${label}`,
              command,
              label: `Attempt ${label} of "${task.planned.id}"`,
            },
            signal,
          );
    byLabel.set(label, {
      changed: diff.files.length > 0,
      diff: renderDiff(diff),
      check: check === null ? null : { ...check, tail: withoutFolder(check.tail, worktreePath) },
    });
  }
  const checks = [...byLabel.values()].map((entry) => entry.check);
  const nonePass = checks.some((check) => check !== null) && !checks.some((check) => check?.passed);
  const base =
    nonePass && command !== null && !signal.aborted
      ? await deps.checks.baseline(run, project, command, signal)
      : null;
  return { byLabel, failingBefore: base?.passed === false };
}

/** A folder's name tells which attempt ran in it, and the judge is not meant to know that. */
function withoutFolder(output: string, folder: string): string {
  return output.replaceAll(folder, ".").replaceAll(folder.replaceAll("\\", "/"), ".");
}
