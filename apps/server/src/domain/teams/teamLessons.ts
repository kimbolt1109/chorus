import type { LessonExposure } from "@chorus/core";

import type { LessonGuidePort, WorkerLessons } from "./teamPorts.js";

/** Teaches nothing: what a team service uses until the playbook is wired in. */
export const NOOP_LESSON_GUIDE: LessonGuidePort = {
  forPlanner: () => [],
  forWorker: () => ({ rules: [], used: [], heldBack: [] }),
  taskReviewed: () => [],
  attemptsJudged: () => [],
  runSettled: () => undefined,
};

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
