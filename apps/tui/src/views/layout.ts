import { lightModeOf, type Thread } from "@chorus/core";

import { padEndVisible, truncateText, visibleWidth } from "@/ui/ansi.js";
import { renderFlame, renderWordmark, WORDMARK_WIDTH } from "@/ui/flame.js";
import { createFrame, foldToAscii, paintOnPage, type Frame } from "@/ui/frame.js";
import { gradientText } from "@/ui/gradient.js";
import { band, keyHints, splitRow } from "@/ui/rows.js";
import type { Theme } from "@/ui/theme.js";

import {
  activeToast,
  agentsAtWork,
  openRequest,
  threadBusy,
  type AppState,
  type Modal,
} from "@/app/state.js";
import {
  chooseDefaultProvider,
  choosePermissionMode,
  firstModelFor,
  threadFolder,
} from "@/app/launch.js";
import { renderComposer } from "./composer.js";
import { renderDock } from "./dock.js";
import { floatOverlay, renderModal } from "./overlays.js";
import { renderSidebar } from "./sidebar.js";
import { layoutTranscript, type Fold, type TranscriptOptions } from "./transcript.js";

export interface LayoutOptions {
  readonly width: number;
  readonly height: number;
  readonly theme: Theme;
  readonly now: number;
  /** Renderer helpers shared by cards; width and frame are filled in here. */
  readonly transcript?: Partial<TranscriptOptions>;
  /** Slash menu highlight and question progress live in the state. */
  readonly state: AppState;
  /** A full-screen section's own body, used instead of the transcript when one is open. */
  readonly screenBody?: (width: number, height: number) => string[];
  /** The owner's home folder, which paths shorten to `~`. */
  readonly homeDir?: string;
  /** False when the terminal keeps its mouse, so folds are worked with a key. */
  readonly mouse?: boolean;
}

export interface LayoutResult {
  readonly frame: Frame;
  /** One-based caret position, or null when the caret should stay hidden. */
  readonly cursor: { readonly row: number; readonly col: number } | null;
  /** Rows the conversation can scroll up from its newest line. */
  readonly maxScroll: number;
  /**
   * The scroll position that puts an item's first row on `screenRow`, or null when it is not in the
   * conversation.
   */
  scrollTo(itemId: string, screenRow?: number): number | null;
  /** The group a step is folded into, or null when it stands alone. */
  groupOf(itemId: string): string | null;
  /** Folds on screen, top to bottom, with the screen rows they cover. */
  readonly visibleFolds: readonly Fold[];
  /** Every fold drawn in the conversation; steps inside a closed group are not among them. */
  readonly folds: readonly Fold[];
  /** Cells the conversation column takes; clicks to the right of it are the side panel's. */
  readonly mainWidth: number;
}

/** The information panel: 42 cells on the right, shown on wide terminals. */
const SIDEBAR_WIDTH = 42;
const MIN_SIDEBAR_SCREEN = 120;
/** The conversation column stops growing here so long lines stay readable. */
const CONTENT_MAX_WIDTH = 100;
/** On the home screen the prompt is a centrepiece, not a full-width bar. */
const HOME_PROMPT_MAX_WIDTH = 75;

/** The motion clock, in seconds. A still screen always shows the same pose. */
function artTime(options: LayoutOptions): number {
  return options.theme.motion ? (options.state.frame * FRAME_MS) / 1000 : 0;
}

/** Milliseconds between animation frames. */
export const FRAME_MS = 120;

function connectionBadge(state: AppState, theme: Theme): string {
  const { palette, styler } = theme;
  switch (state.connection) {
    case "open":
      return styler.fgHex(palette.ok, "● live");
    case "connecting":
    case "reconnecting":
      return styler.fgHex(palette.warn, "○ " + state.connection);
    case "unauthorized":
      return styler.fgHex(palette.danger, "! unauthorized");
    default:
      return styler.fgHex(palette.muted, "○ " + state.connection);
  }
}

/** `~/code/app` instead of the full home path, the way OpenCode shortens the working folder. */
export function shortPath(path: string, homeDir: string = ""): string {
  const home = homeDir.replace(/[\\/]+$/, "");
  if (home !== "" && path.toLowerCase().startsWith(home.toLowerCase())) {
    return `~${path.slice(home.length)}`;
  }
  return path;
}

/** Centres a styled line inside `width` cells. */
function center(line: string, width: number): string {
  const pad = Math.max(0, Math.floor((width - visibleWidth(line)) / 2));
  return " ".repeat(pad) + line;
}

/**
 * The home art: the largest version that leaves the prompt room. Flame over wordmark, then a smaller
 * flame, then the wordmark alone, then plain letters.
 */
function homeArt(options: LayoutOptions, width: number, room: number): string[] {
  const { theme } = options;
  const { styler, palette } = theme;
  const time = artTime(options);
  const wide = width >= WORDMARK_WIDTH + 4;
  const word = wide
    ? renderWordmark(theme, time)
    : [styler.bold(gradientText(styler, "U R I E L", [palette.accent, "#ffffff", palette.accent]))];
  for (const rows of [11, 8, 6]) {
    if (rows + 1 + word.length > room) continue;
    const flame = renderFlame({ theme, width: Math.min(width - 2, rows * 4), rows, time });
    return [...flame, "", ...word];
  }
  return word.length <= room ? word : [];
}

/** Where the thread works on the left, the way to everything else on the right. */
function footerRow(state: AppState, options: LayoutOptions, thread: Thread | null): string {
  const { styler, palette } = options.theme;
  const projectId = thread === null ? state.launchProjectId : thread.projectId;
  const project = state.shell.projects.find((candidate) => candidate.id === projectId) ?? null;
  const cwd = thread?.worktree?.path ?? project?.path ?? state.launchCwd ?? "";
  const branch = thread?.worktree?.branch ?? null;
  // Home already names the folder above the prompt.
  const onHome = thread === null && state.screen === "thread";
  const location = cwd === "" || onHome ? "Uriel" : shortPath(cwd, options.homeDir);

  const right: string[] = [];
  const waiting = (state.thread?.requests ?? []).filter((item) => item.status === "open").length;
  if (state.connection !== "open") right.push(connectionBadge(state, options.theme));
  if (waiting > 0) right.push(styler.bold(styler.fgHex(palette.warn, `needs you (${waiting})`)));
  if (thread !== null && thread.queuedCount > 0) {
    right.push(styler.fgHex(palette.accent, `${thread.queuedCount} queued`));
  }
  const hints =
    options.width >= 60
      ? [
          { key: "ctrl+k", label: "commands" },
          { key: "?", label: "help" },
        ]
      : [{ key: "?", label: "help" }];
  right.push(keyHints(styler, palette.accent, hints));
  const left = `${styler.fgHex(palette.flameLow, "◆")} ${styler.dim(location)}${
    branch === null ? "" : styler.fgHex(palette.accent, ` ${branch}`)
  }`;
  return splitRow(` ${left}`, `${right.join("   ")} `, options.width);
}

/** A message at the top right that says how something went, then leaves. */
function toastRow(state: AppState, options: LayoutOptions, width: number): string | null {
  const toast = activeToast(state, options.now);
  if (toast === null) return null;
  const { styler, palette } = options.theme;
  const [mark, colour] =
    toast.kind === "success"
      ? ["✓", palette.ok]
      : toast.kind === "danger"
        ? ["✗", palette.danger]
        : ["·", palette.accent];
  const text = ` ${styler.fgHex(colour, mark)} ${truncateText(toast.text, Math.max(8, Math.min(70, width - 8)))} `;
  return `${styler.fgHex(colour, "▌")}${band(styler, palette.raisedHigh, text, visibleWidth(text))}`;
}

/** What goes on although no turn runs, and the key that ends it. */
function agentsHint(state: AppState): string | null {
  const count = agentsAtWork(state);
  if (count === 0 || threadBusy(state)) return null;
  return count === 1
    ? "1 agent is still at work. Ctrl+S stops it."
    : `${count} agents are still at work. Ctrl+S stops them.`;
}

function threadIntro(thread: Thread, options: LayoutOptions): string[] {
  const { styler, palette } = options.theme;
  const branch =
    thread.worktree === null ? "project checkout" : `worktree ${thread.worktree.branch}`;
  return [
    "",
    `  ${styler.fgHex(palette.flameLow, "◆")} ${styler.bold(thread.title || "Untitled thread")}`,
    "    " + styler.dim(`${thread.model.model} · ${thread.mode} · ${branch}`),
    "",
    "    " + styler.dim("Say what you want done. Type / for commands."),
  ];
}

/** The scroll window over the transcript, keeping the newest lines visible by default. */
function viewport(lines: readonly string[], height: number, scrollFromBottom: number): string[] {
  if (height <= 0) return [];
  const maxOffset = Math.max(0, lines.length - height);
  const offset = Math.max(0, Math.min(maxOffset, maxOffset - scrollFromBottom));
  const slice = lines.slice(offset, offset + height);
  while (slice.length < height) slice.push("");
  return slice;
}

/**
 * Where the modal sits: a fixed share of the screen so long lists scroll inside it. A notice may
 * take every row, because all of it is there to be read.
 */
export function overlaySize(
  modal: Modal,
  screenWidth: number,
  screenHeight: number,
): { width: number; height: number } {
  const share = Math.min(screenHeight, Math.max(8, Math.min(26, screenHeight - 4)));
  return {
    width: Math.min(screenWidth, Math.max(34, Math.min(84, screenWidth - 6))),
    height: modal.kind === "notice" ? screenHeight : share,
  };
}

/**
 * Composes the screen: the conversation column (centred, capped width), the request card, the prompt
 * and one footer row, with the information panel on the right of wide terminals. On the home screen
 * the flame, folder and prompt sit together in the middle instead. Dialogs float over the result.
 */
export function renderLayout(options: LayoutOptions): LayoutResult {
  const { state, theme } = options;
  const { styler, palette } = theme;
  const width = Math.max(20, options.width);
  const height = Math.max(8, options.height);
  const thread = state.thread?.thread ?? null;
  const onHome = thread === null && state.screen === "thread";
  const showSidebar = !onHome && !state.sidebarHidden && width >= MIN_SIDEBAR_SCREEN;
  const mainWidth = width - (showSidebar ? SIDEBAR_WIDTH : 0);
  const margin = mainWidth >= 60 ? 2 : 0;
  const contentWidth = Math.min(mainWidth - margin, CONTENT_MAX_WIDTH);
  const sidePad = Math.floor((mainWidth - contentWidth) / 2);
  const bodyRows = height - 1;
  let maxScroll = 0;
  let scrollTo: LayoutResult["scrollTo"] = () => null;
  let groupOf: LayoutResult["groupOf"] = () => null;
  let folds: readonly Fold[] = [];
  let visibleFolds: readonly Fold[] = [];

  /** Adds the side panel, the footer, a toast and a dialog, then lays it all on the page. */
  function finish(main: readonly string[], caret: LayoutResult["cursor"]): LayoutResult {
    const sidebar = showSidebar
      ? renderSidebar(state, {
          width: SIDEBAR_WIDTH,
          height: bodyRows,
          theme,
          time: artTime(options),
        })
      : [];
    let rows = Array.from(
      { length: bodyRows },
      (_, index) =>
        padEndVisible(truncateText(main[index] ?? "", mainWidth), mainWidth) +
        (sidebar[index] ?? ""),
    );
    rows.push(footerRow(state, { ...options, width }, thread));

    const overlay =
      state.modal === null
        ? null
        : renderModal(state, {
            ...overlaySize(state.modal, width, height),
            theme,
            now: options.now,
          });
    if (overlay !== null) rows = floatOverlay(overlay, rows, width, theme);

    const toast = toastRow(state, options, width);
    if (toast !== null && rows.length > 2) {
      const start = Math.max(0, width - visibleWidth(toast) - 1);
      rows[1] = `${padEndVisible(truncateText(rows[1] ?? "", start, ""), start)}${toast} `;
    }
    if (!theme.unicode) rows = rows.map(foldToAscii);
    const frame = createFrame(rows, width);
    return {
      frame: styler.noColor
        ? frame
        : { ...frame, rows: frame.rows.map((row) => paintOnPage(row, palette.text, palette.page)) },
      cursor: overlay === null ? caret : null,
      maxScroll,
      scrollTo,
      groupOf,
      folds,
      visibleFolds,
      mainWidth,
    };
  }

  // A section owns the body: no prompt, so it gets every row.
  if (state.screen !== "thread" && options.screenBody !== undefined) {
    const sectionWidth = mainWidth - margin;
    const body = options.screenBody(sectionWidth, bodyRows);
    return finish(
      body.map((row) => " ".repeat(margin / 2) + row),
      null,
    );
  }

  const launchProject =
    state.shell.projects.find((project) => project.id === state.launchProjectId) ?? null;
  const launchProvider = chooseDefaultProvider(
    state.shell.providers,
    state.preferredProfileId,
    launchProject,
  );
  const launchModel = firstModelFor(launchProvider, launchProject);
  const provider = thread
    ? state.shell.providers.find((entry) => entry.profile.id === thread.profileId)
    : launchProvider;
  const request = openRequest(state);
  const composerWidth = onHome ? Math.min(contentWidth, HOME_PROMPT_MAX_WIDTH) : contentWidth;
  const composerPad = Math.floor((mainWidth - composerWidth) / 2);

  const opening = state.shell.threads.find(({ id }) => id === state.openingThreadId);
  const newTitle = launchProject === null ? "New thread" : `New thread · ${launchProject.name}`;

  const composer = renderComposer({
    width: composerWidth,
    styler,
    palette,
    glyphs: theme.glyphs,
    draft: state.draft,
    title:
      thread !== null
        ? thread.title || "Untitled"
        : opening !== undefined
          ? `Opening ${opening.title || "Untitled"}…`
          : newTitle,
    model: thread?.model.model ?? launchModel?.model ?? launchProvider?.profile.label ?? "no model",
    provider: provider?.profile.label,
    effort: thread?.model.effort ?? launchModel?.effort ?? null,
    mode:
      thread?.mode ??
      choosePermissionMode(launchProvider?.capabilities.permissionModes, launchProject, "ask"),
    light: thread?.light === true && lightModeOf(thread, provider?.capabilities) !== undefined,
    branch: thread?.worktree?.branch ?? null,
    tokens: thread?.tokens ?? null,
    busy: threadBusy(state),
    attention: request !== null,
    phase: theme.motion ? state.frame : 0,
    hint: agentsHint(state),
    slashIndex: state.slashIndex,
    maxMenuRows: Math.max(3, Math.min(9, height - 9)),
    maxDraftRows: Math.max(1, Math.min(8, height - 14)),
    attachments: state.attachments,
    pastes: state.pastes,
  });
  const box = composer.lines.slice(composer.menuRows).map((row) => " ".repeat(composerPad) + row);

  /** Puts the slash menu on the rows above the prompt, so opening it moves nothing. */
  const withMenu = (rows: string[], boxTop: number): string[] => {
    const menu = composer.lines.slice(0, composer.menuRows);
    const first = Math.max(0, boxTop - menu.length);
    menu.slice(Math.max(0, menu.length - boxTop)).forEach((row, index) => {
      rows[first + index] = " ".repeat(composerPad) + row;
    });
    return rows;
  };
  const caretAt = (boxTop: number): LayoutResult["cursor"] =>
    state.focus === "composer"
      ? {
          row: boxTop + composer.cursorRow - composer.menuRows + 1,
          col: composerPad + composer.cursorCol,
        }
      : null;

  if (thread === null || state.thread === null) {
    const scope =
      launchProject !== null
        ? `${styler.bold(launchProject.name)}  ${styler.dim(shortPath(launchProject.path, options.homeDir))}`
        : styler.dim(
            state.launchCwd === null ? "Uriel" : shortPath(state.launchCwd, options.homeDir),
          );
    const hints = keyHints(
      styler,
      palette.accent,
      mainWidth >= 60
        ? [
            { key: "/help", label: "keys" },
            { key: "ctrl+o", label: "sessions" },
            { key: "ctrl+p", label: "models" },
            { key: "/exit", label: "leave" },
          ]
        : [{ key: "/help", label: "keys" }],
    );
    const art = homeArt(options, mainWidth, bodyRows - box.length - 7);
    const cluster = [...art, ...(art.length > 0 ? [""] : []), scope, ""];
    const total = cluster.length + box.length + 2;
    const top = Math.max(0, Math.floor((bodyRows - total) * 0.42));
    const rows = [
      ...Array.from({ length: top }, () => ""),
      ...cluster.map((row) => center(row, mainWidth)),
    ];
    const boxTop = rows.length;
    rows.push(...box, "", center(hints, mainWidth));
    return finish(withMenu(rows, boxTop), caretAt(boxTop));
  }

  const folder = threadFolder(state.shell.projects, thread);
  const cwd = folder ?? undefined;
  const transcriptOptions: TranscriptOptions = {
    theme,
    now: options.now,
    frame: theme.motion ? state.frame : 0,
    liveOutput: state.liveOutput,
    collapsed: state.collapsed,
    expanded: state.expanded,
    foldKey: options.mouse === false ? "z" : "click",
    ...(cwd === undefined ? {} : { cwd }),
    ...options.transcript,
    width: contentWidth,
  };
  const card =
    request === null
      ? []
      : renderDock(request, {
          width: contentWidth,
          styler,
          palette,
          glyphs: theme.glyphs,
          transcript: transcriptOptions,
          answers: state.answers,
          questionIndex: state.questionIndex,
          optionIndex: state.dockIndex,
          draft: state.draft.text,
          isDraftMessage: state.isDraftMessage,
          isMessageAside: state.isMessageAside,
          now: options.now,
          folder,
          maxRows: Math.max(3, bodyRows - box.length - 2),
        });

  const viewHeight = Math.max(0, bodyRows - card.length - box.length - (card.length > 0 ? 2 : 1));
  const empty = state.thread.runs.length === 0 && state.thread.items.length === 0;
  const transcript = empty
    ? {
        lines: threadIntro(thread, options),
        itemRows: new Map<string, number>(),
        groupOf: new Map<string, string>(),
        folds: [],
      }
    : layoutTranscript(state.thread, transcriptOptions);
  maxScroll = Math.max(0, transcript.lines.length - viewHeight);
  scrollTo = (itemId, screenRow = 2) => {
    const row = transcript.itemRows.get(itemId);
    return row === undefined ? null : Math.max(0, Math.min(maxScroll, maxScroll - row + screenRow));
  };
  const scrolled = Math.min(maxScroll, state.scrollFromBottom);
  const view = viewport(transcript.lines, viewHeight, scrolled);
  const firstRow = maxScroll - scrolled;
  groupOf = (itemId) => transcript.groupOf.get(itemId) ?? null;
  folds = transcript.folds;
  visibleFolds = folds
    .map((fold) => ({ ...fold, start: fold.start - firstRow, end: fold.end - firstRow }))
    .filter((fold) => fold.end > 0 && fold.start < viewHeight);

  const rows = view.map((row) => " ".repeat(sidePad) + row);
  if (viewHeight > 0) {
    rows.push(
      scrolled > 0
        ? center(styler.fgHex(palette.accent, `↓ ${scrolled} more below`), mainWidth)
        : "",
    );
  }
  if (card.length > 0) rows.push(...card.map((row) => " ".repeat(sidePad) + row), "");
  while (rows.length + box.length < bodyRows) rows.push("");
  const boxTop = Math.max(0, bodyRows - box.length);
  rows.length = Math.min(rows.length, boxTop);
  rows.push(...box);
  return finish(withMenu(rows, boxTop), caretAt(boxTop));
}

/** A one-line summary used by `uriel status` and tests. */
export function describeThread(thread: Thread): string {
  return `${thread.title || "Untitled"} · ${thread.status} · ${thread.model.model}`;
}

/** Exported for tests that assert the sidebar breakpoint. */
export const LAYOUT = { SIDEBAR_WIDTH, MIN_SIDEBAR_SCREEN } as const;
