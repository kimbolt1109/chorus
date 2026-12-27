import {
  isSameRule,
  judgeTrial,
  probabilityBetter,
  tallyTrial,
  TRIAL_MAX_PER_SIDE,
  TRIAL_MIN_PER_SIDE,
  type Lesson,
  type LessonAction,
  type LessonStatus,
  type LessonView,
  type PlaybookSnapshot,
  type Preferences,
  type Reflection,
  type ShellSnapshot,
} from "@chorus/core";

const HOUR = 3_600_000;

interface DemoPlaybook {
  lessons: Lesson[];
  reflections: Reflection[];
}

// One playbook per demo socket, so a decision made in the demo stays made.
const books = new WeakMap<ShellSnapshot, DemoPlaybook>();

function results(used: [number, number], heldBack: [number, number], at: string) {
  const side = ([passed, total]: [number, number], isUsed: boolean) =>
    Array.from({ length: total }, (_, index) => ({
      key: `demo-${isUsed ? "with" : "without"}-${index}`,
      used: isUsed,
      passed: index < passed,
      at,
    }));
  return [...side(used, true), ...side(heldBack, false)];
}

function createBook(shell: ShellSnapshot): DemoPlaybook {
  const at = (hoursAgo: number) => new Date(Date.now() - hoursAgo * HOUR).toISOString();
  const runId = shell.teamRuns[0]?.id ?? "demo-run";
  const lesson = (id: string, fields: Partial<Lesson> & Pick<Lesson, "rule">): Lesson => ({
    id,
    role: "builder",
    projectId: null,
    kinds: [],
    why: "",
    origin: "run",
    sourceRunId: runId,
    status: "proposed",
    assigned: 0,
    results: [],
    decision: null,
    createdAt: at(30),
    updatedAt: at(2),
    ...fields,
  });
  return {
    lessons: [
      lesson("demo-callers", {
        rule: "When you change how a function fails, find its callers first and update every one of them in the same task.",
        why: "Two of three tasks were sent back because a caller still expected the old error.",
        kinds: ["implement"],
      }),
      lesson("demo-timers", {
        projectId: "chorus",
        rule: "Use fake timers in every test that waits, so no test sleeps for real.",
        why: "Three reviews in a row asked for this.",
        kinds: ["implement", "test"],
        status: "trial",
        assigned: 11,
        results: results([5, 6], [2, 5], at(3)),
      }),
      lesson("demo-schemas", {
        projectId: "chorus",
        rule: "Build packages/core before you run the server's tests.",
        status: "in_use",
        results: results([8, 8], [3, 8], at(20)),
        decision: {
          by: "evidence",
          reason: "Passed review first time more often: 8 of 8 with it, 3 of 8 without",
          at: at(20),
        },
      }),
      lesson("demo-short", {
        rule: "Keep every summary under three sentences.",
        status: "retired",
        results: results([16, 30], [15, 30], at(200)),
        decision: {
          by: "evidence",
          reason: "No clear difference: 16 of 30 with it, 15 of 30 without",
          at: at(200),
        },
      }),
    ],
    reflections: [
      {
        id: "demo-look",
        runId,
        projectId: "chorus",
        goal: shell.teamRuns[0]?.goal ?? "Team run",
        model: { profileId: "claude", model: "opus-5.5" },
        status: "done",
        note: "Two tasks broke a caller they did not look at. The third was a one-off typo, so it is not a lesson.",
        lessonIds: ["demo-callers"],
        evidenceKey: "demo",
        inputTokens: 3_480,
        outputTokens: 212,
        at: at(2),
      },
    ],
  };
}

const STATUS_AFTER: Record<Exclude<LessonAction, "delete">, LessonStatus> = {
  try: "trial",
  use: "in_use",
  retire: "retired",
};

/** Demo answers for the Playbook page: every button works, and nothing is learned or paid for. */
export function demoPlaybookCall(
  method: string,
  args: Record<string, unknown>,
  shell: ShellSnapshot,
  preferences: Preferences,
): unknown {
  if (!method.startsWith("playbook.")) return undefined;
  const book = books.get(shell) ?? createBook(shell);
  books.set(shell, book);
  const now = new Date().toISOString();

  if (method === "playbook.get") {
    const names = new Map(shell.projects.map((project) => [project.id, project.name]));
    return {
      mode: preferences.playbookMode,
      lessons: book.lessons.map((lesson) => toView(lesson, names)),
      reflections: book.reflections,
      latestRunId: shell.teamRuns[0]?.id ?? null,
      minPerSide: TRIAL_MIN_PER_SIDE,
      maxPerSide: TRIAL_MAX_PER_SIDE,
    } satisfies PlaybookSnapshot;
  }
  if (method === "playbook.decide") {
    const action = args.action as LessonAction;
    book.lessons =
      action === "delete"
        ? book.lessons.filter((lesson) => lesson.id !== args.lessonId)
        : book.lessons.map((lesson) =>
            lesson.id !== args.lessonId
              ? lesson
              : {
                  ...lesson,
                  status: STATUS_AFTER[action],
                  ...(action === "try" ? { results: [], assigned: 0 } : {}),
                  decision:
                    action === "try" ? null : { by: "user", reason: "You decided this", at: now },
                },
          );
    return { ok: true };
  }
  if (method === "playbook.save") {
    const rule = String(args.rule ?? "");
    const existing = book.lessons.find((lesson) => lesson.id === args.lessonId);
    const saved: Lesson = {
      id: existing?.id ?? `demo-own-${book.lessons.length}`,
      origin: existing?.origin ?? "user",
      sourceRunId: existing?.sourceRunId ?? null,
      status: existing?.status ?? "in_use",
      assigned: 0,
      decision: existing?.decision ?? { by: "user", reason: "You wrote it", at: now },
      createdAt: existing?.createdAt ?? now,
      kinds: existing?.kinds ?? [],
      results: existing !== undefined && isSameRule(existing.rule, rule) ? existing.results : [],
      role: args.role === "planner" ? "planner" : "builder",
      projectId: typeof args.projectId === "string" ? args.projectId : null,
      rule,
      why: String(args.why ?? ""),
      updatedAt: now,
    };
    book.lessons = [saved, ...book.lessons.filter((lesson) => lesson.id !== saved.id)];
    return saved;
  }
  // Learning needs a real run and a real model, which the demo has neither of.
  return undefined;
}

function toView(lesson: Lesson, names: ReadonlyMap<string, string>): LessonView {
  const { used, heldBack } = tallyTrial(lesson.results);
  const compared = used.total > 0 && heldBack.total > 0;
  return {
    lesson,
    projectName: lesson.projectId === null ? null : (names.get(lesson.projectId) ?? null),
    trial: {
      used,
      heldBack,
      confidence: compared ? probabilityBetter(used, heldBack) : null,
      reason: judgeTrial({ used, heldBack }).reason,
    },
  };
}
