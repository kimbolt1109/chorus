import type { LessonAction, LessonView, PlaybookMode, PlaybookSnapshot } from "@chorus/core";

import { detailLines, type PanelRow } from "@/views/panel.js";
import { timeAgo } from "./format.js";
import { createDialogs, type Answer } from "./dialogs.js";
import { createListScreen, type ListScreenSpec } from "./listScreen.js";
import type { Screen, ScreenHost } from "./types.js";

const MODE_ROW = "mode";
const LESSON = "lesson:";
const REFLECTION = "reflection:";
const BAR_CELLS = 12;

const MODES: Record<PlaybookMode, { label: string; next: PlaybookMode; about: string }> = {
  off: {
    label: "Off",
    next: "suggest",
    about: "Agents get no lessons and Uriel learns nothing new.",
  },
  suggest: {
    label: "Suggest, and ask me first",
    next: "auto",
    about:
      "A run with problems costs one more read-only turn, which may propose a lesson. No agent sees a lesson until you try or use it.",
  },
  auto: {
    label: "Try project lessons alone",
    next: "off",
    about:
      "Lessons about one project start their trial without asking. Lessons for every project, lessons for the planner, lessons that name a command, package, env or config file or which tests run, and lessons in another alphabet still wait for you.",
  },
};

function lessonFor(data: PlaybookSnapshot, rowId: string | null): LessonView | null {
  if (rowId === null || !rowId.startsWith(LESSON)) return null;
  const id = rowId.slice(LESSON.length);
  return data.lessons.find((view) => view.lesson.id === id) ?? null;
}

function whereText(view: LessonView): string {
  if (view.lesson.projectId === null) return "every project";
  return view.projectName ?? "a removed project";
}

/** "5 of 12": how far a trial is from its first possible decision. */
function progressText(data: PlaybookSnapshot, view: LessonView): string {
  const side = (total: number): number => Math.min(total, data.minPerSide);
  const done = side(view.trial.used.total) + side(view.trial.heldBack.total);
  return `${done} of ${data.minPerSide * 2}`;
}

function lessonRow(data: PlaybookSnapshot, view: LessonView): PanelRow {
  const row = {
    id: `${LESSON}${view.lesson.id}`,
    label: view.lesson.rule,
    // The project is in the detail: a lesson is a sentence, and leaves no room beside it.
    meta: "",
  };
  switch (view.lesson.status) {
    case "proposed":
      return { ...row, tone: "warn", badge: "new" };
    case "trial":
      return { ...row, tone: "accent", badge: progressText(data, view) };
    case "in_use":
      return { ...row, tone: "ok" };
    case "retired":
      return { ...row, tone: "muted" };
  }
}

function sideLine(label: string, side: { passed: number; total: number }): string {
  const filled = side.total === 0 ? 0 : Math.round((side.passed / side.total) * BAR_CELLS);
  const bar = "█".repeat(filled) + "░".repeat(BAR_CELLS - filled);
  const count = side.total === 0 ? "none yet" : `${side.passed} of ${side.total}`;
  return `${label.padEnd(8)} ${bar} ${count}`;
}

function trialLines(data: PlaybookSnapshot, view: LessonView, width: number): string[] {
  const { used, heldBack, confidence, reason } = view.trial;
  if (view.lesson.status !== "trial" && used.total + heldBack.total === 0) return [];
  const lines = [
    "Passed review the first time:",
    sideLine("With", used),
    sideLine("Without", heldBack),
  ];
  if (view.lesson.status === "trial") {
    const sure = confidence === null ? "" : ` ${Math.round(confidence * 100)}% sure it helps.`;
    lines.push(
      ...detailLines(
        [
          `${reason.split(":")[0]}.${sure} Decides after ${data.minPerSide} to ${data.maxPerSide} tasks on each side.`,
        ],
        width,
      ),
    );
  }
  return [...lines, ""];
}

function lessonDetail(data: PlaybookSnapshot, view: LessonView, width: number): string[] {
  const { lesson } = view;
  const kinds =
    lesson.kinds.length === 0
      ? "all tasks"
      : `${lesson.kinds.map((kind) => (kind === "implement" ? "code" : kind)).join(", ")} tasks`;
  const who = lesson.role === "planner" ? "the planner" : "builders";
  const actions = {
    proposed: "t try it · u use it now · x discard",
    trial: "u use it now · x retire · e edit",
    in_use: "t put on trial · x retire · e edit",
    retired: "t try again · u use it · d delete",
  }[lesson.status];
  return [
    "Lesson:",
    ...detailLines([lesson.rule], width),
    "",
    ...(lesson.why === "" ? [] : ["Why:", ...detailLines([lesson.why], width), ""]),
    ...trialLines(data, view, width),
    ...detailLines(
      [
        `For ${who} in ${whereText(view)}, ${kinds}.`,
        ...(lesson.decision === null ? [] : [`${lesson.decision.reason}.`]),
      ],
      width,
    ),
    "",
    ...detailLines(
      [lesson.role === "planner" ? actions.replace(/^t [^·]+ · /, "") : actions],
      width,
    ),
  ];
}

function detail(data: PlaybookSnapshot, rowId: string | null, width: number): string[] {
  const view = lessonFor(data, rowId);
  if (view !== null) return lessonDetail(data, view, width);
  if (rowId?.startsWith(REFLECTION)) {
    const entry = data.reflections.find(({ id }) => id === rowId.slice(REFLECTION.length));
    if (entry === undefined) return [];
    const spent = entry.inputTokens + entry.outputTokens;
    return [
      "Run:",
      ...detailLines([entry.goal], width),
      "",
      "Found:",
      ...detailLines(
        [entry.status === "running" ? "Still looking. r to refresh." : entry.note],
        width,
      ),
      "",
      `${entry.lessonIds.length} lesson(s) · ${spent.toLocaleString("en-US")} tokens · ${entry.model.model}`,
      "",
      "l learn from this run again",
    ];
  }
  const mode = MODES[data.mode];
  return [
    "Learning:",
    ...detailLines([`${mode.label}. ${mode.about}`], width),
    "",
    ...detailLines(
      [
        "Uriel keeps a lesson only when tasks that got it pass review the first time more often than tasks that did not. Reviewers, checks and pass scores can never be changed by a lesson.",
      ],
      width,
    ),
    "",
    "Enter or m changes this · n write a lesson",
  ];
}

/** The project of the open thread, or the one that holds the folder `uriel` runs in. */
function currentProjectId(host: ScreenHost): string | null {
  const state = host.state();
  const open = state.thread?.thread.projectId;
  if (open !== null && open !== undefined) return open;
  const folder = host.workspace();
  return state.shell.projects.find((project) => project.path === folder)?.id ?? null;
}

/** What Uriel learned: lessons that wait, are on trial, in use or retired, and the runs behind them. */
export function createPlaybookScreen(host: ScreenHost): Screen {
  const dialogs = createDialogs(host, "playbook");

  /** Runs one request and turns a refusal, such as "three are on trial", into a toast. */
  async function attempt(work: () => Promise<string>): Promise<"refresh"> {
    try {
      host.toast("success", await work());
    } catch (error) {
      host.toast("danger", error instanceof Error ? error.message : String(error));
    }
    return "refresh";
  }

  const decide = (key: string, label: string, action: LessonAction, done: string) => ({
    key,
    label,
    async run(_host: ScreenHost, data: PlaybookSnapshot, rowId: string | null) {
      const view = lessonFor(data, rowId);
      if (view === null) {
        host.toast("info", "Select a lesson first.");
        return;
      }
      if (action === "delete" && view.lesson.status !== "retired") {
        host.toast("info", "Retire the lesson first, then delete it.");
        return;
      }
      const apply = () =>
        attempt(async () => {
          await host.client.request("playbook.decide", { lessonId: view.lesson.id, action });
          return done;
        });
      if (action !== "delete") return apply();
      dialogs.confirm({
        title: "Delete this lesson?",
        body: `${view.lesson.rule}\n\nWhat its trial showed is deleted too. This cannot be undone.`,
        label: "Delete",
        command: "delete",
        run: async () => {
          await apply();
          await screen.reload();
        },
      });
      return;
    },
  });

  async function save(view: LessonView | null, values: Answer["values"]): Promise<void> {
    const rule = (values.rule ?? "").trim();
    if (rule === "") throw new Error("A lesson needs one instruction.");
    const here = view?.lesson.projectId ?? currentProjectId(host);
    const isHere = values.where === "this project";
    if (isHere && here === null) {
      throw new Error("Open a thread in a project first, or choose every project.");
    }
    await host.client.request("playbook.save", {
      ...(view === null ? {} : { lessonId: view.lesson.id, kinds: view.lesson.kinds }),
      rule,
      why: values.why ?? "",
      role: values.role === "planner" ? "planner" : "builder",
      projectId: isHere ? here : null,
    });
    host.toast(
      "success",
      view === null ? "Saved. Every matching task gets it from now on." : "Saved.",
    );
    await screen.reload();
  }

  function openForm(view: LessonView | null): void {
    const everywhere = view === null ? currentProjectId(host) === null : !view.lesson.projectId;
    dialogs.ask({
      title: view === null ? "Write a lesson" : "Edit the lesson",
      command: "save",
      about: view?.lesson.id ?? "new",
      fields: [
        {
          key: "rule",
          label: "Lesson",
          kind: "text",
          value: view?.lesson.rule ?? "",
          hint: "one instruction: what to do, and when",
        },
        {
          key: "why",
          label: "Why",
          kind: "text",
          value: view?.lesson.why ?? "",
          hint: "optional",
        },
        {
          key: "role",
          label: "For",
          kind: "choice",
          choices: ["builder", "planner"],
          value: view?.lesson.role ?? "builder",
          hint: "builders do the tasks · the planner splits the goal",
        },
        {
          key: "where",
          label: "Where",
          kind: "choice",
          choices: ["this project", "every project"],
          value: everywhere ? "every project" : "this project",
          hint: "this project · every project",
        },
      ],
      refusal: "Not saved",
      later: `Lesson not saved, press ${view === null ? "n" : "e on it"} to try again`,
      send: ({ values }) => save(view, values),
    });
  }

  /** Goes on from the mode the list shows, unless that was changed elsewhere since. */
  async function changeMode(shown: PlaybookSnapshot): Promise<"refresh"> {
    const { mode } = await host.client.request("playbook.get", {});
    if (mode !== shown.mode) {
      const label = MODES[mode].label.toLowerCase();
      host.toast("info", `Playbook is now: ${label}. Press again to change it.`);
      return "refresh";
    }
    return attempt(async () => {
      const { next } = MODES[mode];
      await host.client.request("preferences.update", { patch: { playbookMode: next } });
      return `Playbook: ${MODES[next].label.toLowerCase()}.`;
    });
  }

  const spec: ListScreenSpec<PlaybookSnapshot> = {
    id: "playbook",
    title: "Playbook",
    // Each lesson lists its own keys in the detail, so this line stays short enough for 80 columns.
    help: "j/k select · n new · l learn · m mode · r refresh",

    load: () => host.client.request("playbook.get", {}),

    sections(_host, data) {
      const withStatus = (status: LessonView["lesson"]["status"]): PanelRow[] =>
        data.lessons
          .filter((view) => view.lesson.status === status)
          .map((view) => lessonRow(data, view));
      return [
        {
          title: "Learning",
          rows: [
            {
              id: MODE_ROW,
              label: MODES[data.mode].label,
              meta: "",
              tone: data.mode === "off" ? "muted" : "ok",
            },
          ],
        },
        { title: "Waiting for you", rows: withStatus("proposed") },
        { title: "On trial", rows: withStatus("trial") },
        { title: "In use", rows: withStatus("in_use") },
        {
          title: "Learned from",
          rows: data.reflections.map((entry) => ({
            id: `${REFLECTION}${entry.id}`,
            label: entry.goal,
            meta: timeAgo(entry.at, Date.now()),
            badge:
              entry.status === "done"
                ? `${entry.lessonIds.length} new`
                : entry.status === "running"
                  ? "looking"
                  : "failed",
            tone:
              entry.status === "failed"
                ? "danger"
                : entry.status === "running"
                  ? "accent"
                  : "muted",
          })),
        },
        { title: "Retired", rows: withStatus("retired") },
      ];
    },

    detail: (_host, data, rowId, width) => detail(data, rowId, width),

    actions: [
      {
        key: "enter",
        label: "Change the mode",
        async run(_host, data, rowId) {
          return rowId === MODE_ROW ? changeMode(data) : undefined;
        },
      },
      { key: "m", label: "Change the mode", run: (_host, data) => changeMode(data) },
      decide("t", "Try a lesson", "try", "On trial: half of the matching tasks will get it."),
      decide("u", "Use a lesson", "use", "In use for every matching task."),
      decide("x", "Retire a lesson", "retire", "Retired. No agent gets it any more."),
      decide("d", "Delete a lesson", "delete", "Deleted."),
      {
        key: "n",
        label: "Write a lesson",
        async run() {
          openForm(null);
        },
      },
      {
        key: "e",
        label: "Edit a lesson",
        async run(_host, data, rowId) {
          const view = lessonFor(data, rowId);
          if (view === null) host.toast("info", "Select a lesson first.");
          else openForm(view);
        },
      },
      {
        key: "l",
        label: "Learn from a run",
        async run(_host, data, rowId) {
          const picked = data.reflections.find(({ id }) => rowId === `${REFLECTION}${id}`);
          const runId = picked?.runId ?? data.latestRunId;
          if (runId === null) {
            host.toast("info", "No team run has finished yet.");
            return;
          }
          return attempt(async () => {
            await host.client.request("playbook.reflect", { runId });
            return "Looking at the run. Press r in a moment.";
          });
        },
      },
    ],
  };

  const screen = createListScreen(host, spec);
  return {
    ...screen,
    async submit(command, value, values) {
      await dialogs.submit(command, value, values);
    },
  };
}
