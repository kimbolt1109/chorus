import type { Effort, PermissionMode, ProviderEntry, ShellSnapshot } from "@chorus/core";
import { describeLightThread, PERMISSION_MODE_ORDER } from "@chorus/core";

import { cleanText, stripAnsi, truncateText, visibleWidth, wrapText } from "@/ui/ansi.js";
import { clipToWidth, dropCells } from "@/ui/frame.js";
import { band, keyHints, splitRow } from "@/ui/rows.js";
import { voiceColor, type Theme } from "@/ui/theme.js";
import type { AppState, DiffScope, Modal, NewThreadDraft } from "@/app/state.js";
import { sidebarThreads } from "@/app/state.js";
import { resumeThreads } from "@/app/launch.js";
import type { TextInput } from "@/ui/textInput.js";
import { timeAgo } from "@/app/screens/format.js";
import { SLASH_COMMANDS } from "./composer.js";
import { diffLines } from "./transcript.js";

export interface OverlayOptions {
  readonly width: number;
  readonly height: number;
  readonly theme: Theme;
  readonly now: number;
}

const INSET = 3;
/** Edge, title and the blank row under it, then the blank row, the hints and the edge at the foot. */
const DIALOG_CHROME = 6;

type DialogSize = Pick<OverlayOptions, "width" | "height">;

function innerWidth(options: DialogSize): number {
  return Math.max(14, options.width - INSET * 2);
}

/** Body rows a dialog can show without growing past its height. */
function bodyRoom(options: DialogSize): number {
  return Math.max(1, options.height - DIALOG_CHROME);
}

type Hint = { readonly key: string; readonly label: string };

const PICK_HINTS: readonly Hint[] = [
  { key: "↑↓", label: "move" },
  { key: "enter", label: "select" },
  { key: "esc", label: "close" },
];

/**
 * A raised card with half-block edges, which read as soft corners. Title on top, body, then the keys
 * that work here. Every row is exactly the dialog's width.
 */
function dialog(
  title: string,
  body: readonly string[],
  options: OverlayOptions,
  hints: readonly Hint[],
): string[] {
  const { styler, palette } = options.theme;
  const inner = innerWidth(options);
  const width = inner + INSET * 2;
  const row = (text: string): string =>
    band(styler, palette.raised, `${" ".repeat(INSET)}${truncateText(text, inner)}`, width);
  const edge = (glyph: string): string => styler.fgHex(palette.raised, glyph.repeat(width));
  return [
    edge("▄"),
    row(`${styler.fgHex(palette.flameLow, "◆")} ${styler.bold(truncateText(title, inner - 2))}`),
    row(""),
    ...body.map(row),
    row(""),
    row(keyHints(styler, palette.accent, hints)),
    edge("▀"),
  ];
}

/** A dialog row; the selected one sits on the blue band with a marker, so it shows without colour. */
function dialogRow(
  text: string,
  selected: boolean,
  options: OverlayOptions,
  right: string = "",
): string {
  const { styler, palette } = options.theme;
  const inner = innerWidth(options);
  const mark = selected ? `${styler.fgHex(palette.accent, "›")} ` : "  ";
  const row = splitRow(mark + (selected ? styler.bold(text) : text), `${right} `, inner);
  return selected ? band(styler, palette.selectedBand, row, inner) : row;
}

function dialogNote(text: string, options: OverlayOptions): string {
  return `  ${options.theme.styler.dim(text)}`;
}

/** The search field with its caret. */
function dialogSearch(query: TextInput, placeholder: string, options: OverlayOptions): string {
  const { styler, palette } = options.theme;
  const inner = innerWidth(options);
  const caret = styler.fgHex(palette.flameHigh, "▏");
  const room = inner - 4;
  // Keep the caret in view when the text is longer than the field.
  const before = query.text.slice(0, query.cursor);
  const hiddenCells = Math.max(0, visibleWidth(before) - room);
  const text =
    query.text === ""
      ? caret + styler.dim(placeholder)
      : dropCells(before, hiddenCells) + caret + query.text.slice(query.cursor);
  return band(styler, palette.raisedHigh, ` ${styler.fgHex(palette.accent, "›")} ${text}`, inner);
}

interface ListEntry {
  readonly text: string;
  readonly right?: string;
  /** Entries that share a group sit under one heading. */
  readonly group?: string;
}

/** The part of a list that fits in `room` rows, headings included, with the selection in view. */
function dialogList(
  entries: readonly ListEntry[],
  index: number,
  room: number,
  options: OverlayOptions,
): string[] {
  const { styler, palette } = options.theme;
  const selected = Math.max(0, Math.min(index, entries.length - 1));
  const rows: string[] = [];
  let selectedRow = 0;
  let group: string | undefined;
  entries.forEach((entry, position) => {
    if (entry.group !== undefined && entry.group !== group) {
      if (rows.length > 0) rows.push("");
      rows.push(`  ${styler.bold(styler.fgHex(palette.accent, entry.group))}`);
      group = entry.group;
    }
    if (position === selected) selectedRow = rows.length;
    rows.push(dialogRow(entry.text, position === selected, options, entry.right));
  });
  // The first entry brings its heading with it.
  const start = Math.max(0, Math.min(rows.length - room, selectedRow - Math.floor(room / 2)));
  return rows.slice(start, start + room);
}

// ---------------------------------------------------------------------------
// Command palette
// ---------------------------------------------------------------------------

export interface PaletteRow {
  readonly id: string;
  readonly title: string;
  readonly meta: string;
  readonly group: "Actions" | "Threads";
}

const PALETTE_ACTIONS: readonly { id: string; title: string; meta: string }[] = [
  { id: "newThread", title: "New thread", meta: "start a conversation" },
  { id: "sections", title: "Sections", meta: "teams, councils, settings…" },
  { id: "teams", title: "Team runs", meta: "plans and approvals" },
  { id: "councils", title: "Councils", meta: "several models, one decision" },
  { id: "workflows", title: "Workflows", meta: "runs and questions" },
  { id: "schedules", title: "Scheduled tasks", meta: "prompts on a clock" },
  { id: "timers", title: "Timers", meta: "send a message later" },
  { id: "usage", title: "Usage", meta: "tokens and cost" },
  { id: "settings", title: "Settings", meta: "providers, backends, devices" },
  { id: "files", title: "Files", meta: "search, read, edit" },
  { id: "pullRequests", title: "Pull requests", meta: "comment and merge" },
  { id: "terminal", title: "Terminal", meta: "a shell in the workspace" },
  { id: "models", title: "Switch model", meta: "this thread" },
  { id: "diff", title: "Show changes", meta: "diff for this thread" },
  { id: "fork", title: "Fork thread", meta: "copy into a new thread" },
  { id: "pin", title: "Pin or unpin thread", meta: "keep it on top" },
  { id: "light", title: "Light thread on or off", meta: "without your own setup" },
  { id: "settle", title: "Settle or reopen thread", meta: "close its sessions" },
  { id: "archive", title: "Archive thread", meta: "keep its history" },
  { id: "help", title: "Keys and commands", meta: "reference" },
  { id: "sidebar", title: "Toggle side panel", meta: "ctrl+b" },
  { id: "quit", title: "Exit Uriel", meta: "/exit or /quit" },
];

/** Threads and actions matching the palette query, actions first when nothing is typed. */
export function paletteRows(state: AppState, query: TextInput): PaletteRow[] {
  const term = query.text.trim().toLowerCase();
  const actions: PaletteRow[] = PALETTE_ACTIONS.filter(
    (action) => term === "" || action.title.toLowerCase().includes(term),
  ).map((action) => ({ id: action.id, title: action.title, meta: action.meta, group: "Actions" }));

  const threads: PaletteRow[] = sidebarThreads(state.shell)
    .filter((thread) => term === "" || (thread.title || "Untitled").toLowerCase().includes(term))
    .slice(0, 20)
    .map((thread) => ({
      id: `thread:${thread.id}`,
      title: thread.title || "Untitled thread",
      meta: `${thread.status} · ${thread.model.model}`,
      group: "Threads" as const,
    }));

  return [...actions, ...threads];
}

export function renderPalette(
  state: AppState,
  modal: Extract<Modal, { kind: "palette" }>,
  options: OverlayOptions,
): string[] {
  const { styler } = options.theme;
  const rows = paletteRows(state, modal.query);
  const entries = rows.map((row) => ({
    text: row.title,
    right: styler.dim(truncateText(row.meta, 34)),
    group: row.group,
  }));
  const body = [dialogSearch(modal.query, "Search commands and sessions", options), ""];
  if (rows.length === 0) body.push(dialogNote("Nothing matches. Try fewer letters.", options));
  body.push(...dialogList(entries, modal.index, bodyRoom(options) - 2, options));
  return dialog("Commands", body, options, PICK_HINTS);
}

// ---------------------------------------------------------------------------
// Model picker
// ---------------------------------------------------------------------------

export interface ModelRow {
  readonly profileId: string;
  readonly model: string;
  readonly effort: Effort | null;
  readonly label: string;
  readonly provider: string;
  readonly detail: string;
}

function enabledProviders(shell: ShellSnapshot): ProviderEntry[] {
  return shell.providers.filter((entry) => entry.profile.enabled);
}

/** Every model of every enabled provider, with one row per effort where the model has efforts. */
export function modelRows(shell: ShellSnapshot): ModelRow[] {
  const rows: ModelRow[] = [];
  for (const entry of enabledProviders(shell)) {
    for (const info of entry.status?.models ?? []) {
      const efforts: (Effort | null)[] = info.efforts.length > 0 ? [...info.efforts] : [null];
      for (const effort of efforts) {
        rows.push({
          profileId: entry.profile.id,
          model: info.id,
          effort,
          label: info.label || info.id,
          provider: entry.profile.label,
          detail: `${entry.profile.label}${effort === null ? "" : ` · ${effort}`}`,
        });
      }
    }
  }
  return rows;
}

export function filterModels(rows: readonly ModelRow[], query: string): ModelRow[] {
  const term = query.trim().toLowerCase();
  if (term === "") return [...rows];
  return rows.filter(
    (row) =>
      row.label.toLowerCase().includes(term) ||
      row.model.toLowerCase().includes(term) ||
      row.detail.toLowerCase().includes(term),
  );
}

export function renderModels(
  state: AppState,
  modal: Extract<Modal, { kind: "models" }>,
  options: OverlayOptions,
): string[] {
  const { styler, palette } = options.theme;
  const all = modelRows(state.shell);
  const rows = filterModels(all, modal.query.text);
  const thread = state.thread?.thread ?? null;
  const entries = rows.map((row) => {
    const current =
      thread !== null &&
      row.profileId === thread.profileId &&
      row.model === thread.model.model &&
      row.effort === (thread.model.effort ?? null);
    const dot = styler.fgHex(voiceColor(`${row.profileId} ${row.provider}`), "●");
    return {
      text: `${dot} ${row.label}${current ? styler.fgHex(palette.ok, "  in use") : ""}`,
      right: styler.dim(row.effort ?? ""),
      group: row.provider,
    };
  });
  const body = [dialogSearch(modal.query, "Search models", options), ""];
  if (all.length === 0) {
    body.push(dialogNote("No provider reports models yet.", options));
    body.push(dialogNote("Sign a tool in through its own CLI, then reopen this.", options));
  } else if (rows.length === 0) {
    body.push(dialogNote("Nothing matches. Try fewer letters.", options));
  }
  body.push(...dialogList(entries, modal.index, bodyRoom(options) - 2, options));
  return dialog("Models", body, options, PICK_HINTS);
}

// ---------------------------------------------------------------------------
// Help, confirm, notice, diff, new thread
// ---------------------------------------------------------------------------

const HELP_ROWS: readonly string[] = [
  "Global",
  "  ctrl+k   command palette         ctrl+b   toggle side panel",
  "  ctrl+g   sections                ctrl+f   find in thread",
  "  ctrl+n   new thread              ctrl+p   model picker",
  "  ctrl+o   open a session          ctrl+t   cycle permission mode",
  "  ctrl+s   stop the running turn   ?        this help",
  "  ctrl+c   exit                    /exit    leave the workbench",
  "  esc      back out of a section",
  "",
  "Sessions",
  "  ctrl+o   pick a session from this folder",
  "",
  "Conversation",
  "  j / k    scroll                  pgup/pgdn page",
  "  g / G    oldest / latest         z        open or close the last steps in view",
  "  Z        all steps, in full, close tab      back to the prompt",
  "  click    open or close the steps, then any long output or diff",
  "  wheel    scroll                  shift+drag select text to copy",
  "",
  "Prompt",
  "  enter    send                    ctrl+enter steer a running turn",
  "  /        commands: up/down choose, tab completes, enter runs",
  "  pgup/pgdn scroll the conversation without leaving the prompt",
  "  esc      stop when running, else clear the draft",
  "  ctrl+j   newline                 ctrl+w   delete the word before",
  "  ctrl+u   delete to line start    up/down  history",
  "  ctrl+v   paste clipboard         alt+v    paste clipboard",
  "  paste    long text folds to [Pasted text #N +lines]; an image path attaches",
  "",
  "Approvals",
  "  y        allow once              a        always allow",
  "  n        deny                    N        always deny",
  "  left/right choose an option      enter    confirm it",
  "  esc      deny",
  "  once you have typed something, letters go to the prompt",
  "",
  "Questions",
  "  1-9      pick a choice           enter    next question or send",
  "  esc      skip",
  "",
  "Slash commands",
  ...SLASH_COMMANDS.map((command) => `  ${command.name.padEnd(14)} ${command.description}`),
];

/** The heading `loadDiff` puts before each file: `modify src/a.ts  +3 -1`. */
const DIFF_FILE_ROW = /^(\w+) (.+?) {2}\+(\d+) -(\d+)$/;

/** Furthest a scrolling dialog may go before its last row would leave the bottom. */
export function maxModalOffset(modal: Modal, size: DialogSize): number {
  const room = bodyRoom(size);
  if (modal.kind === "notice") return Math.max(0, noticeRows(modal, size).length - room);
  if (modal.kind === "help") return Math.max(0, HELP_ROWS.length - room);
  if (modal.kind === "diff") {
    // Every file heading after the first also gets a blank row above it.
    const headings = modal.rows.filter((row) => DIFF_FILE_ROW.test(row)).length;
    return Math.max(0, modal.rows.length + headings - room);
  }
  return 0;
}

export function renderHelp(
  modal: Extract<Modal, { kind: "help" }>,
  options: OverlayOptions,
): string[] {
  const { styler, palette } = options.theme;
  const offset = Math.min(modal.offset, maxModalOffset(modal, options));
  const body = HELP_ROWS.slice(offset, offset + bodyRoom(options)).map((row) => {
    if (!row.startsWith("  ")) return styler.bold(styler.fgHex(palette.accent, row));
    const command = /^ {2}(\/\S+)(\s+)(.*)$/.exec(row);
    if (command === null) return row;
    return `  ${styler.fgHex(palette.text, command[1] ?? "")}${command[2] ?? ""}${styler.dim(command[3] ?? "")}`;
  });
  return dialog("Help", body, options, [
    { key: "↑↓", label: "scroll" },
    { key: "esc", label: "close" },
  ]);
}

export function renderConfirm(
  modal: Extract<Modal, { kind: "confirm" }>,
  options: OverlayOptions,
): string[] {
  return dialog(modal.title, wrapText(modal.body, innerWidth(options)), options, [
    { key: "enter", label: modal.label.toLowerCase() },
    { key: "esc", label: "cancel" },
  ]);
}

function noticeRows(modal: Extract<Modal, { kind: "notice" }>, size: DialogSize): string[] {
  return modal.rows.flatMap((row) => wrapText(row, innerWidth(size)));
}

export function renderNotice(
  modal: Extract<Modal, { kind: "notice" }>,
  options: OverlayOptions,
): string[] {
  const limit = maxModalOffset(modal, options);
  const offset = Math.min(modal.offset ?? 0, limit);
  const body = noticeRows(modal, options).slice(offset, offset + bodyRoom(options));
  const below = limit - offset;
  return dialog(modal.title, body, options, [
    ...(limit > 0 ? [{ key: "↑↓", label: "scroll" }] : []),
    { key: "esc", label: below > 0 ? `close   ↓ ${below} more` : "close" },
  ]);
}

/** A single-line text prompt. */
export function renderPrompt(
  modal: Extract<Modal, { kind: "prompt" }>,
  options: OverlayOptions,
): string[] {
  const room = Math.max(1, bodyRoom(options) - 2);
  const label = wrapText(cleanText(modal.label), innerWidth(options)).slice(0, room);
  const body = [
    ...label.map((row) => options.theme.styler.dim(row)),
    "",
    dialogSearch(modal.value, "", options),
  ];
  return dialog(modal.title, body, options, [
    { key: "enter", label: "confirm" },
    { key: "esc", label: "cancel" },
  ]);
}

/** A multi-field form: one focused row, values edited in place. */
export function renderForm(
  modal: Extract<Modal, { kind: "form" }>,
  options: OverlayOptions,
): string[] {
  const { styler, palette } = options.theme;
  const labelWidth = Math.min(22, Math.max(...modal.fields.map((field) => field.label.length)) + 2);
  const body: string[] = [];
  modal.fields.forEach((field, index) => {
    const focused = index === modal.index;
    const value = modal.values[field.key] ?? field.value ?? "";
    const label = truncateText(field.label, labelWidth - 1).padEnd(labelWidth);
    const typed = field.kind === "secret" ? "•".repeat(Math.min(24, value.length)) : value;
    let shown = typed === "" ? styler.dim("—") : typed;
    if (field.kind === "toggle") {
      shown = value === "true" ? styler.fgHex(palette.ok, "● on") : styler.dim("○ off");
    } else if (field.kind === "choice") {
      shown = focused ? `${styler.dim("‹")} ${typed} ${styler.dim("›")}` : typed;
    } else if (focused) {
      shown = `${typed}${styler.fgHex(palette.flameHigh, "▏")}`;
    }
    body.push(dialogRow(`${focused ? label : styler.dim(label)}${shown}`, focused, options));
    if (field.hint !== undefined && focused) {
      body.push(dialogNote(`${" ".repeat(labelWidth)}${field.hint}`, options));
    }
  });
  const last = modal.index >= modal.fields.length - 1;
  return dialog(modal.title, body, options, [
    { key: "↑↓", label: "field" },
    { key: "←→", label: "change" },
    { key: "enter", label: last ? "save" : "next" },
    { key: "esc", label: "cancel" },
  ]);
}

/** Every section, in the order the switcher lists them. */
export const SECTIONS: readonly { id: string; title: string; description: string }[] = [
  { id: "thread", title: "Conversation", description: "the open thread" },
  { id: "teams", title: "Team runs", description: "plans, tasks, approvals" },
  { id: "councils", title: "Councils", description: "several models, one decision" },
  { id: "layers", title: "Layers", description: "GrokBot topology and scorecard" },
  { id: "playbook", title: "Playbook", description: "what Uriel learned from its runs" },
  { id: "workflows", title: "Workflows", description: "runs, steps and questions" },
  { id: "schedules", title: "Scheduled tasks", description: "prompts on a clock" },
  { id: "timers", title: "Timers", description: "send a message later" },
  { id: "usage", title: "Usage", description: "tokens and cost across tools" },
  { id: "settings", title: "Settings", description: "providers, backends, devices" },
  { id: "files", title: "Files", description: "search, read and edit" },
  { id: "pullRequests", title: "Pull requests", description: "list, comment, merge" },
  { id: "terminal", title: "Terminal", description: "a shell in the workspace (Ctrl+] returns)" },
];

export function renderSwitcher(
  modal: Extract<Modal, { kind: "switcher" }>,
  options: OverlayOptions,
): string[] {
  const { styler } = options.theme;
  const entries = SECTIONS.map((section) => ({
    text: section.title,
    right: styler.dim(section.description),
  }));
  return dialog(
    "Sections",
    dialogList(entries, modal.index, bodyRoom(options), options),
    options,
    PICK_HINTS,
  );
}

/** Threads in the launch folder matching the query, newest first. */
export function renderResume(
  state: AppState,
  modal: Extract<Modal, { kind: "resume" }>,
  options: OverlayOptions,
): string[] {
  const { styler, palette } = options.theme;
  const threads = resumeThreads(state.shell, state.launchProjectId, modal.query.text);
  const project =
    state.shell.projects.find((candidate) => candidate.id === state.launchProjectId) ?? null;
  const entries = threads.map((thread) => {
    const provider = state.shell.providers.find((entry) => entry.profile.id === thread.profileId);
    const voice = voiceColor(`${provider?.profile.kind ?? ""} ${provider?.profile.label ?? ""}`);
    const waiting = thread.status === "waiting";
    const status = waiting
      ? styler.fgHex(palette.warn, "  needs you")
      : thread.status === "running"
        ? styler.fgHex(palette.accent, "  running")
        : "";
    return {
      text: `${styler.fgHex(voice, "●")} ${thread.title || "Untitled"}${status}`,
      right: styler.dim(`${thread.model.model}  ${timeAgo(thread.updatedAt, options.now)}`),
    };
  });
  const placeholder = project === null ? "Search sessions" : `Search sessions in ${project.name}`;
  const body = [dialogSearch(modal.query, placeholder, options), ""];
  if (project === null) {
    body.push(dialogNote("No project matches this folder yet.", options));
  } else if (threads.length === 0) {
    body.push(
      dialogNote(
        modal.query.text === ""
          ? `No sessions in ${project.name} yet. Send a message to start one.`
          : "Nothing matches. Try fewer letters.",
        options,
      ),
    );
  }
  body.push(...dialogList(entries, modal.index, bodyRoom(options) - 2, options));
  return dialog("Sessions", body, options, PICK_HINTS);
}

/** Transcript search results. */
export function renderFind(
  modal: Extract<Modal, { kind: "find" }>,
  options: OverlayOptions,
): string[] {
  const { styler } = options.theme;
  const count = modal.results.length;
  const body = [dialogSearch(modal.query, "Search the conversation", options), ""];
  if (modal.query.text !== "") {
    body.push(dialogNote(`${count} match${count === 1 ? "" : "es"}, newest first`, options));
  }
  const entries = modal.results.map((line) => {
    const split = line.indexOf(": ");
    const label = line.slice(0, Math.max(0, split)).replaceAll("_", " ");
    return { text: cleanText(line.slice(split + 2)), right: styler.dim(label) };
  });
  body.push(...dialogList(entries, modal.index, bodyRoom(options) - 3, options));
  return dialog("Find", body, options, [
    { key: "↑↓", label: "move" },
    { key: "enter", label: "go to it" },
    { key: "esc", label: "close" },
  ]);
}

/** Styles a whole diff listing: a heading per file, then that file's own line numbers. */
function diffListing(rows: readonly string[], options: OverlayOptions): string[] {
  const { styler, palette } = options.theme;
  const width = innerWidth(options);
  const out: string[] = [];
  let patch: string[] = [];
  const flush = (): void => {
    if (patch.length === 0) return;
    out.push(...diffLines(patch.join("\n"), { theme: options.theme, width }, patch.length));
    patch = [];
  };
  for (const row of rows) {
    const file = DIFF_FILE_ROW.exec(row);
    if (file === null) {
      patch.push(row);
      continue;
    }
    flush();
    if (out.length > 0) out.push("");
    out.push(
      splitRow(
        `${styler.fgHex(palette.accent, "±")} ${styler.bold(file[2] ?? "")} ${styler.dim(file[1] ?? "")}`,
        `${styler.fgHex(palette.diffAdd, `+${file[3] ?? 0}`)} ${styler.fgHex(palette.diffRemove, `−${file[4] ?? 0}`)}`,
        width,
      ),
    );
  }
  flush();
  return out;
}

export function renderDiff(
  modal: Extract<Modal, { kind: "diff" }>,
  options: OverlayOptions,
): string[] {
  const room = bodyRoom(options);
  const listing = diffListing(modal.rows, options);
  const offset = Math.min(modal.offset, Math.max(0, listing.length - room));
  const body = modal.loading
    ? [dialogNote("Loading changes…", options)]
    : listing.slice(offset, offset + room);
  const below = Math.max(0, listing.length - offset - room);
  return dialog(`${modal.title} · ${diffScopeLabel(modal.scope)}`, body, options, [
    { key: "↑↓", label: "scroll" },
    { key: "]", label: "next scope" },
    { key: "esc", label: below > 0 ? `close   ↓ ${below} more` : "close" },
  ]);
}

export function diffScopeLabel(scope: DiffScope): string {
  switch (scope) {
    case "run":
      return "last turn";
    case "thread":
      return "whole thread";
    case "uncommitted":
      return "uncommitted";
    case "changes":
      return "changes vs base";
    case "commit":
      return "a commit";
  }
}

export function nextDiffScope(scope: DiffScope): DiffScope {
  const order: DiffScope[] = ["uncommitted", "run", "thread", "changes"];
  const index = order.indexOf(scope);
  return order[(index + 1) % order.length] ?? "uncommitted";
}

const MODES: readonly PermissionMode[] = PERMISSION_MODE_ORDER;

/** The project choices a new thread can use: scratch, or one of the added projects. */
export function newThreadProjects(state: AppState): { id: string | null; name: string }[] {
  return [
    { id: null, name: "Scratch (no project)" },
    ...state.shell.projects.map((project) => ({ id: project.id, name: project.name })),
  ];
}

export function newThreadProviders(state: AppState): ProviderEntry[] {
  const enabled = enabledProviders(state.shell);
  return enabled.length > 0 ? enabled : state.shell.providers;
}

export function newThreadModels(state: AppState, profileIndex: number): ModelRow[] {
  const provider = newThreadProviders(state)[profileIndex];
  if (provider === undefined) return [];
  return modelRows({ ...state.shell, providers: [provider] });
}

/** Cycles one field of the wizard, wrapping at the ends. */
export function adjustDraftField(
  draft: NewThreadDraft,
  delta: number,
  counts: { projects: number; providers: number; models: number },
): NewThreadDraft {
  switch (draft.field) {
    case 0:
      return {
        ...draft,
        projectIndex: wrap(draft.projectIndex + delta, counts.projects),
        modelIndex: 0,
      };
    case 1:
      return {
        ...draft,
        profileIndex: wrap(draft.profileIndex + delta, counts.providers),
        modelIndex: 0,
      };
    case 2:
      return { ...draft, modelIndex: wrap(draft.modelIndex + delta, counts.models) };
    case 3: {
      const index = MODES.indexOf(draft.mode);
      return { ...draft, mode: MODES[wrap(index + delta, MODES.length)] ?? "ask" };
    }
    case 4:
      return { ...draft, worktree: !draft.worktree };
    default:
      return { ...draft, light: !draft.light };
  }
}

function wrap(value: number, count: number): number {
  if (count <= 0) return 0;
  return ((value % count) + count) % count;
}

export function renderNewThread(
  state: AppState,
  modal: Extract<Modal, { kind: "newThread" }>,
  options: OverlayOptions,
): string[] {
  const { styler, palette } = options.theme;
  const draft = modal.draft;
  const projects = newThreadProjects(state);
  const providers = newThreadProviders(state);
  const models = newThreadModels(state, draft.profileIndex);
  const project = projects[draft.projectIndex];
  const provider = providers[draft.profileIndex];
  const model = models[draft.modelIndex];
  const scratch = project?.id === null || project === undefined;
  const lightMode = provider?.capabilities.lightThreads;

  const field = (index: number, label: string, value: string): string => {
    const selected = draft.field === index;
    const name = label.padEnd(11);
    return dialogRow(
      selected
        ? `${name}${styler.dim("‹")} ${value} ${styler.dim("›")}`
        : `${styler.dim(name)}  ${value}`,
      selected,
      options,
    );
  };
  const voice = voiceColor(`${provider?.profile.kind ?? ""} ${provider?.profile.label ?? ""}`);
  const body = [
    field(0, "Project", project?.name ?? "—"),
    field(
      1,
      "Provider",
      provider === undefined ? "—" : `${styler.fgHex(voice, "●")} ${provider.profile.label}`,
    ),
    field(
      2,
      "Model",
      model === undefined
        ? "—"
        : `${model.label}${model.effort === null ? "" : ` (${model.effort})`}`,
    ),
    field(3, "Mode", draft.mode),
    field(4, "Worktree", scratch ? "not for a scratch thread" : draft.worktree ? "yes" : "no"),
    field(
      5,
      "Light",
      lightMode === undefined ? "not with this provider" : draft.light ? "yes" : "no",
    ),
  ];
  if (draft.field === 5 && lightMode !== undefined) {
    const text = wrapText(describeLightThread(lightMode), innerWidth(options) - 2);
    body.push("", ...text.map((row) => dialogNote(row, options)));
  }
  if (providers.length === 0) {
    body.push("", styler.fgHex(palette.warn, "  No provider is available."));
  } else if (models.length === 0) {
    body.push("", styler.fgHex(palette.warn, "  This provider reports no models."));
  }

  return dialog("New thread", body, options, [
    { key: "↑↓", label: "field" },
    { key: "←→", label: "change" },
    { key: "enter", label: "start" },
    { key: "esc", label: "cancel" },
  ]);
}

/** The full overlay for whichever modal is open, or null when none is. */
export function renderModal(state: AppState, options: OverlayOptions): string[] | null {
  const modal = state.modal;
  if (modal === null) return null;
  switch (modal.kind) {
    case "palette":
      return renderPalette(state, modal, options);
    case "models":
      return renderModels(state, modal, options);
    case "help":
      return renderHelp(modal, options);
    case "confirm":
      return renderConfirm(modal, options);
    case "notice":
      return renderNotice(modal, options);
    case "diff":
      return renderDiff(modal, options);
    case "newThread":
      return renderNewThread(state, modal, options);
    case "prompt":
      return renderPrompt(modal, options);
    case "form":
      return renderForm(modal, options);
    case "find":
      return renderFind(modal, options);
    case "switcher":
      return renderSwitcher(modal, options);
    case "resume":
      return renderResume(state, modal, options);
  }
}

/**
 * Floats a dialog over the screen. The screen stays readable behind it as faint text, so the owner
 * keeps their place, and the dialog's own rows are untouched.
 */
export function floatOverlay(
  rows: readonly string[],
  behind: readonly string[],
  screenWidth: number,
  theme: Theme,
): string[] {
  const width = Math.min(screenWidth, Math.max(...rows.map((row) => visibleWidth(row))));
  const top = Math.max(0, Math.floor((behind.length - rows.length) / 2));
  const left = Math.max(0, Math.floor((screenWidth - width) / 2));
  const faint = (text: string): string => theme.styler.fgHex(theme.palette.border, text);
  return behind.map((row, index) => {
    // Solid blocks would stay loud in any colour, so the art and meters step back entirely.
    const plain = stripAnsi(row).replace(/[▀▄█▌▏▎▍▋▊▉]/g, " ");
    const overlay = rows[index - top];
    if (overlay === undefined) return faint(plain);
    return (
      faint(clipToWidth(plain, left).padEnd(left)) +
      truncateText(overlay, width) +
      faint(dropCells(plain, left + width))
    );
  });
}
