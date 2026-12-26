import {
  assignSide,
  judgeTrial,
  needsOwnerApproval,
  tallyTrial,
  type Lesson,
  type LessonExposure,
  type TrialResult,
} from "@chorus/core";

/** Trials that may run at once in one project. More would split too few tasks over too many ideas. */
export const MAX_TRIALS = 3;

export interface RecordedLessons {
  readonly lessons: Lesson[];
  /** One line for the team feed for every lesson this result settled. */
  readonly notices: string[];
}

/**
 * Adds a reviewed task to every lesson on trial that its worker was compared for, then settles each
 * lesson whose results now decide it. A task that is already there is left alone.
 */
export function recordReview(
  lessons: readonly Lesson[],
  input: { exposure: LessonExposure; key: string; passed: boolean; at: string },
): RecordedLessons {
  return addResults(lessons, input.key, input.at, (lesson) => {
    const used = input.exposure.used.includes(lesson.id);
    if (!used && !input.exposure.heldBack.includes(lesson.id)) return null;
    return { result: { used, passed: input.passed }, assigned: lesson.assigned };
  });
}

/**
 * Adds a best-of-N contest. One attempt winning means the others lost, so counting every attempt
 * would count the same fact twice and keep useless lessons 21% of the time. A contest therefore
 * gives each lesson one result: the balanced coin picks a side, and it passed if that side won.
 */
export function recordContest(
  lessons: readonly Lesson[],
  input: {
    exposures: readonly LessonExposure[];
    winnerThreadId: string;
    /** Whether the winner then passed its review and check; a loser of both sides wins nothing. */
    passed: boolean;
    key: string;
    at: string;
  },
): RecordedLessons {
  const winner = input.exposures.find((entry) => entry.threadId === input.winnerThreadId);
  if (winner === undefined) return { lessons: [...lessons], notices: [] };
  return addResults(lessons, input.key, input.at, (lesson) => {
    const compared =
      input.exposures.some((entry) => entry.used.includes(lesson.id)) &&
      input.exposures.some((entry) => entry.heldBack.includes(lesson.id));
    if (!compared) return null;
    const used = assignSide(lesson.id, lesson.assigned);
    const lessonWon = winner.used.includes(lesson.id);
    const passed = input.passed && used === lessonWon;
    return { result: { used, passed }, assigned: lesson.assigned + 1 };
  });
}

function addResults(
  lessons: readonly Lesson[],
  key: string,
  at: string,
  resultFor: (
    lesson: Lesson,
  ) => { result: Pick<TrialResult, "used" | "passed">; assigned: number } | null,
): RecordedLessons {
  const notices: string[] = [];
  const next = lessons.map((lesson) => {
    if (lesson.status !== "trial") return lesson;
    if (lesson.results.some((result) => result.key === key)) return lesson;
    const outcome = resultFor(lesson);
    if (outcome === null) return lesson;
    const { result, assigned } = outcome;
    const results = [...lesson.results, { key, ...result, at }];
    const settled = settle({ ...lesson, assigned, results }, at);
    if (settled.status === "in_use") {
      notices.push(`Playbook: keeping "${lesson.rule}" (${settled.decision?.reason ?? ""}).`);
    } else if (settled.status === "retired") {
      notices.push(`Playbook: dropping "${lesson.rule}" (${settled.decision?.reason ?? ""}).`);
    }
    return settled;
  });
  return { lessons: next, notices };
}

function settle(lesson: Lesson, at: string): Lesson {
  const { verdict, reason } = judgeTrial(tallyTrial(lesson.results));
  if (verdict === "running") return { ...lesson, updatedAt: at };
  return {
    ...lesson,
    status: verdict === "keep" ? "in_use" : "retired",
    decision: { by: "evidence", reason, at },
    updatedAt: at,
  };
}

/** True when another lesson can go on trial where `lesson` applies. */
export function hasTrialRoom(lessons: readonly Lesson[], lesson: Lesson): boolean {
  const overlapping = lessons.filter(
    (other) =>
      other.id !== lesson.id &&
      other.status === "trial" &&
      (other.projectId === null ||
        lesson.projectId === null ||
        other.projectId === lesson.projectId),
  );
  return overlapping.length < MAX_TRIALS;
}

/** Puts a lesson on trial from the start: results from an earlier trial or wording do not count. */
export function startTrial(lesson: Lesson, at: string): Lesson {
  return { ...lesson, status: "trial", assigned: 0, results: [], decision: null, updatedAt: at };
}

/**
 * In automatic mode, starts the oldest waiting lessons that may start alone: written for a builder in
 * one project. A lesson for every project crosses from one repository into all the others, and a
 * trial cannot tell whether a command or config rule is safe, so those steps are always the user's.
 */
export function startWaitingTrials(lessons: readonly Lesson[], at: string): Lesson[] {
  let next = [...lessons];
  const waiting = lessons
    .filter(
      (lesson) =>
        lesson.status === "proposed" &&
        lesson.role === "builder" &&
        lesson.projectId !== null &&
        !needsOwnerApproval(lesson.rule),
    )
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  for (const lesson of waiting) {
    if (!hasTrialRoom(next, lesson)) continue;
    next = next.map((entry) => (entry.id === lesson.id ? startTrial(entry, at) : entry));
  }
  return next;
}
