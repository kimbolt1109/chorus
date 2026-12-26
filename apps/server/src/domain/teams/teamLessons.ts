import type { LessonExposure, TeamRun } from "@chorus/core";

import type { TeamPersistence } from "./teamPersistence.js";
import type { LessonGuidePort, WorkerLessons } from "./teamPorts.js";

/** Teaches nothing: what a team service uses until the playbook is wired in. */
export const NOOP_LESSON_GUIDE: LessonGuidePort = {
  forPlanner: () => [],
  forWorker: () => ({ rules: [], used: [], heldBack: [] }),
  taskReviewed: () => [],
  taskFailed: () => [],
  attemptsJudged: () => [],
  runSettled: () => undefined,
};

type ScoringStore = Pick<TeamPersistence, "getRun" | "listTasks" | "postSystem">;

/** A worker whose turns finished with nothing usable did not pass the first time. */
export function scoreUnusableReply(
  lessons: LessonGuidePort,
  persistence: ScoringStore,
  run: TeamRun,
  taskId: string,
  threadId: string,
): void {
  const latest = persistence.listTasks(run.id).find((task) => task.id === taskId);
  if (latest === undefined) return;
  const now = persistence.getRun(run.id) ?? run;
  for (const line of lessons.taskFailed(now, latest, threadId)) {
    persistence.postSystem(run.id, line);
  }
}

/**
 * Scores a task after its first review, against the run as it is now: the check on the base commit
 * may have been taken after `run` was read. A best-of-N task is one contest between its attempts,
 * decided by how the winner fared here.
 */
export function scoreFirstReview(
  lessons: LessonGuidePort,
  persistence: ScoringStore,
  run: TeamRun,
  taskId: string,
): void {
  const latest = persistence.listTasks(run.id).find((task) => task.id === taskId);
  if (latest === undefined) return;
  const now = persistence.getRun(run.id) ?? run;
  const lines =
    latest.planned.topology === "best_of_n" && latest.activeThreadId !== null
      ? lessons.attemptsJudged(now, latest, latest.activeThreadId)
      : lessons.taskReviewed(now, latest);
  for (const line of lines) {
    persistence.postSystem(run.id, line);
  }
}

/** The task's exposures with one more thread, or unchanged when that thread got and missed nothing. */
export function withExposure(
  current: readonly LessonExposure[] | undefined,
  threadId: string,
  lessons: WorkerLessons,
): LessonExposure[] | undefined {
  if (lessons.used.length === 0 && lessons.heldBack.length === 0) {
    return current === undefined ? undefined : [...current];
  }
  const others = (current ?? []).filter((entry) => entry.threadId !== threadId);
  return [...others, { threadId, used: lessons.used, heldBack: lessons.heldBack }];
}
