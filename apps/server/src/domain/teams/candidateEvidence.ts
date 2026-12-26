import { withoutFolders, type Diff, type Project, type TeamRun, type TeamTask } from "@chorus/core";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";

import type { FailedCheck, TeamChecks } from "./teamChecks.js";
import type { CheckOutput } from "./teamPrompts.js";

/** Shared between the candidates of one judge prompt, so more attempts do not mean a longer one. */
const DIFF_BUDGET_BYTES = 48_000;
/** One generated file must not crowd out the rest of a change. */
const FILE_DIFF_BYTES = 8_000;
/** How many of the files left out are named; a committed build folder can leave out thousands. */
const NAMED_LEFT_OUT = 5;

export interface CandidateEvidence {
  /** False when the attempt left no change. */
  changed: boolean;
  diff: string;
  /** Uriel's run of the check on this attempt; null when there was none. */
  check: CheckOutput | null;
  /** True when it fails the way the commit the attempt started from already does. */
  failedBefore: boolean;
}

export interface JudgeEvidence {
  byLabel: ReadonlyMap<string, CandidateEvidence>;
}

export const NO_EVIDENCE: JudgeEvidence = { byLabel: new Map() };

export interface EvidenceSource {
  label: string;
  worktreePath: string | null;
  baseRef: string | null;
}

/** The patches of one change, saying in one line what had to be left out whole. */
export function renderDiff(diff: Diff): string {
  const leftOut: string[] = [];
  const patches = diff.files.map((file) => {
    if (!file.binary && !file.truncated) return file.patch;
    if (!file.binary && file.patch !== "") {
      return `${file.patch}(${file.path} is cut here: over the size limit)\n`;
    }
    leftOut.push(file.path);
    return "";
  });
  if (leftOut.length === 0) return patches.join("");
  const named = leftOut.slice(0, NAMED_LEFT_OUT).join(", ");
  const more = leftOut.length > NAMED_LEFT_OUT ? ", ..." : "";
  const counted = leftOut.length === 1 ? "1 file is" : `${leftOut.length} files are`;
  return `${patches.join("")}(${counted} left out, binary or over the size limit: ${named}${more})\n`;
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
  const failures: Array<{ label: string; failed: FailedCheck }> = [];
  for (const { label, worktreePath, baseRef } of candidates) {
    if (worktreePath === null || baseRef === null || signal.aborted) continue;
    const diff = await deps.git.diff(worktreePath, baseRef, "HEAD", {
      maxFileBytes: FILE_DIFF_BYTES,
      maxTotalBytes,
    });
    const result =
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
    // A folder's name tells which attempt ran in it, and the judge is not meant to know that.
    const check =
      result === null
        ? null
        : {
            command: result.command,
            passed: result.passed,
            tail: withoutFolders(result.tail, [worktreePath]),
          };
    byLabel.set(label, {
      changed: diff.files.length > 0,
      diff: renderDiff(diff),
      check,
      failedBefore: false,
    });
    if (result?.passed === false) {
      const { output, truncated } = result;
      const at = { folder: worktreePath, commit: baseRef };
      const failed = { command: result.command, output, truncated, ...at };
      failures.push({ label, failed });
    }
  }
  // Only now, so a base check never runs beside a candidate's suite.
  for (const { label, failed } of failures) {
    if (signal.aborted) break;
    const compared = await deps.checks.compareWithBase(run, project, failed, signal);
    const seen = byLabel.get(label)!;
    byLabel.set(label, { ...seen, failedBefore: compared?.sameFailure === true });
  }
  return { byLabel };
}
