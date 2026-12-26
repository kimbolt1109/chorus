import type {
  Lesson,
  LessonStatus,
  LessonView,
  PlaybookMode,
  PlaybookSnapshot,
} from "@chorus/core";

export const PLAYBOOK_POLL_MS = 5_000;

export const MODES: readonly { value: PlaybookMode; label: string; about: string }[] = [
  {
    value: "off",
    label: "Off",
    about: "Agents get no lessons and Uriel learns nothing new. What it learned so far is kept.",
  },
  {
    value: "suggest",
    label: "Suggest",
    about:
      "A run with problems costs one more read-only turn, which may suggest a lesson. No agent sees it until you try it or use it.",
  },
  {
    value: "auto",
    label: "Automatic",
    about:
      "Lessons about one project start their trial without asking. Lessons for every project, lessons for the planner, lessons that name a command, package, env or config file or which tests run, and lessons in another alphabet still wait for you.",
  },
];

export function lessonsWith(snapshot: PlaybookSnapshot, status: LessonStatus): LessonView[] {
  return snapshot.lessons.filter((view) => view.lesson.status === status);
}

export function whereLabel(view: LessonView): string {
  if (view.lesson.projectId === null) return "Every project";
  return view.projectName ?? "Removed project";
}

const KIND_LABEL: Record<Lesson["kinds"][number], string> = {
  implement: "code tasks",
  research: "research tasks",
  test: "test tasks",
  docs: "docs tasks",
};

/** "Builders, code tasks": who gets the lesson, and on what work. */
export function audienceLabel(lesson: Lesson): string {
  const who = lesson.role === "planner" ? "The planner" : "Builders";
  return [who, ...lesson.kinds.map((kind) => KIND_LABEL[kind])].join(", ");
}

/** What a trial still needs, in the words of someone waiting for it. */
export function trialProgress(snapshot: PlaybookSnapshot, view: LessonView): string {
  const { used, heldBack, confidence } = view.trial;
  const missing =
    Math.max(0, snapshot.minPerSide - used.total) +
    Math.max(0, snapshot.minPerSide - heldBack.total);
  if (missing > 0) {
    return `${missing} more ${missing === 1 ? "task" : "tasks"} before the first decision`;
  }
  const sure = confidence === null ? 0 : Math.round(confidence * 100);
  return `${sure}% sure it helps. Still comparing, up to ${snapshot.maxPerSide} tasks on each side.`;
}

export function sidePercent(side: { passed: number; total: number }): number {
  return side.total === 0 ? 0 : Math.round((side.passed / side.total) * 100);
}
