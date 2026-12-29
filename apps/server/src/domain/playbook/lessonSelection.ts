import {
  assignAttemptSide,
  assignSide,
  probabilityBetter,
  tallyTrial,
  type Lesson,
  type LessonExposure,
  type LessonRole,
  type TeamTask,
} from "@chorus/core";

/** Lessons in use that fit in one prompt. More would cost tokens on every turn and dilute the brief. */
export const MAX_LESSONS_IN_PROMPT = 8;

type TaskKind = TeamTask["planned"]["kind"];

export interface WorkerSelection {
  readonly rules: string[];
  readonly used: string[];
  readonly heldBack: string[];
  /** Lessons whose balanced coin was flipped, so the caller moves their counter on. */
  readonly flipped: string[];
}

/** Lessons in use for a role in one project: the user's own first, then the best proven. */
export function lessonsInUse(
  lessons: readonly Lesson[],
  role: LessonRole,
  projectId: string,
  kind: TaskKind | null,
): Lesson[] {
  return lessons
    .filter((lesson) => lesson.status === "in_use" && fits(lesson, role, projectId, kind))
    .map((lesson) => ({ lesson, strength: strengthOf(lesson) }))
    .sort((a, b) => b.strength - a.strength)
    .slice(0, MAX_LESSONS_IN_PROMPT)
    .map((entry) => entry.lesson);
}

/**
 * The lessons one worker gets. A lesson on trial goes to one side of the comparison: for the attempts
 * of a best-of-N task they alternate, for any other task a balanced coin decides.
 */
export function selectForWorker(input: {
  readonly lessons: readonly Lesson[];
  readonly projectId: string;
  readonly kind: TaskKind;
  readonly taskKey: string;
  /** Position among the attempts of a best-of-N task, or null for a single worker. */
  readonly attempt: number | null;
}): WorkerSelection {
  const { lessons, projectId, kind, taskKey, attempt } = input;
  const inUse = lessonsInUse(lessons, "builder", projectId, kind);
  const onTrial = lessons.filter(
    (lesson) => lesson.status === "trial" && fits(lesson, "builder", projectId, kind),
  );
  const getsIt = (lesson: Lesson): boolean =>
    attempt === null
      ? assignSide(lesson.id, lesson.assigned)
      : assignAttemptSide(lesson.id, taskKey, attempt);
  const tried = onTrial.filter(getsIt);
  const used = [...inUse, ...tried];
  return {
    rules: used.map((lesson) => lesson.rule),
    used: used.map((lesson) => lesson.id),
    heldBack: onTrial.filter((lesson) => !tried.includes(lesson)).map((lesson) => lesson.id),
    flipped: attempt === null ? onTrial.map((lesson) => lesson.id) : [],
  };
}

/**
 * For a later stage or a retry of a task: every lesson in use now, and for lessons still on trial the
 * side the task was on before, so one task never counts for both sides.
 */
export function repeatForTask(input: {
  readonly lessons: readonly Lesson[];
  readonly projectId: string;
  readonly kind: TaskKind;
  readonly earlier: LessonExposure;
}): WorkerSelection {
  const { lessons, projectId, kind, earlier } = input;
  const stillOnTrial = (ids: readonly string[]): Lesson[] =>
    lessons.filter((lesson) => lesson.status === "trial" && ids.includes(lesson.id));
  const used = [
    ...lessonsInUse(lessons, "builder", projectId, kind),
    ...stillOnTrial(earlier.used),
  ];
  return {
    rules: used.map((lesson) => lesson.rule),
    used: used.map((lesson) => lesson.id),
    heldBack: stillOnTrial(earlier.heldBack).map((lesson) => lesson.id),
    flipped: [],
  };
}

function fits(lesson: Lesson, role: LessonRole, projectId: string, kind: TaskKind | null): boolean {
  return (
    lesson.role === role &&
    (lesson.projectId === null || lesson.projectId === projectId) &&
    (kind === null || lesson.kinds.length === 0 || lesson.kinds.includes(kind))
  );
}

function strengthOf(lesson: Lesson): number {
  if (lesson.origin === "user") return 2;
  const { used, heldBack } = tallyTrial(lesson.results);
  return probabilityBetter(used, heldBack);
}
