import {
  appendTail,
  applyShellEvent,
  applyThreadEvent,
  type Attachment,
  type PermissionMode,
  type Project,
  type RequestState,
  type Run,
  type ShellEvent,
  type ShellSnapshot,
  type Thread,
  type ThreadEvent,
  type ThreadSnapshot,
  type TurnItem,
} from "@chorus/core";

import type { ConnectionState } from "@/client/urielClient.js";
import type { PasteEntry } from "@/ui/paste.js";
import { createTextInput, type TextInput } from "@/ui/textInput.js";

export type Focus = "sidebar" | "transcript" | "composer";

/** Every full-screen section the workbench can show. `thread` is the conversation itself. */
export type ScreenId =
  | "thread"
  | "teams"
  | "councils"
  | "layers"
  | "playbook"
  | "workflows"
  | "schedules"
  | "timers"
  | "usage"
  | "settings"
  | "files"
  | "pullRequests"
  | "terminal";

export type FormFieldKind = "text" | "choice" | "toggle" | "secret";

export interface FormFieldSpec {
  readonly key: string;
  readonly label: string;
  readonly kind: FormFieldKind;
  readonly value?: string;
  readonly choices?: readonly string[];
  readonly hint?: string;
}

export type DiffScope = "run" | "thread" | "uncommitted" | "changes" | "commit";

export interface NewThreadDraft {
  /** Which row of the wizard has focus: project, provider, model, mode, worktree, light. */
  readonly field: number;
  readonly projectIndex: number;
  readonly profileIndex: number;
  readonly modelIndex: number;
  readonly mode: PermissionMode;
  readonly worktree: boolean;
  readonly light: boolean;
  readonly title: string;
}

export type Modal =
  | { readonly kind: "palette"; readonly query: TextInput; readonly index: number }
  | { readonly kind: "models"; readonly query: TextInput; readonly index: number }
  | { readonly kind: "help"; readonly offset: number }
  | {
      readonly kind: "confirm";
      readonly title: string;
      readonly body: string;
      readonly label: string;
      /** Command id the confirm runs when accepted. */
      readonly command: string;
      readonly argument: string | null;
    }
  | {
      readonly kind: "notice";
      readonly title: string;
      readonly rows: readonly string[];
      /** Rows scrolled past, in a notice that is taller than the screen. */
      readonly offset?: number;
    }
  | {
      readonly kind: "diff";
      readonly title: string;
      readonly scope: DiffScope;
      readonly rows: readonly string[];
      readonly offset: number;
      readonly loading: boolean;
    }
  | { readonly kind: "newThread"; readonly draft: NewThreadDraft }
  | {
      readonly kind: "prompt";
      readonly title: string;
      readonly label: string;
      /** Command id handed to the screen that opened the prompt. */
      readonly command: string;
      readonly value: TextInput;
    }
  | {
      readonly kind: "form";
      readonly title: string;
      readonly command: string;
      readonly fields: readonly FormFieldSpec[];
      readonly index: number;
      readonly values: Readonly<Record<string, string>>;
    }
  | {
      readonly kind: "find";
      readonly query: TextInput;
      readonly index: number;
      /** Matching transcript lines, newest search first. */
      readonly results: readonly string[];
      /** The transcript item behind each result, in the same order. */
      readonly itemIds: readonly string[];
    }
  | { readonly kind: "switcher"; readonly index: number }
  | { readonly kind: "resume"; readonly query: TextInput; readonly index: number };

export type Notice = Extract<Modal, { readonly kind: "notice" }>;

export interface Toast {
  readonly kind: "info" | "success" | "danger";
  readonly text: string;
  readonly at: number;
}

/** What the owner has marked and written for one part of a question. */
export interface PartAnswer {
  /** In the order they were pressed. */
  readonly picks: readonly string[];
  /** The words in the prompt, kept here while another part is on the screen. */
  readonly typed: string;
  /** What the paste chips in those words stand for: the prompt counts its chips from one again. */
  readonly pastes: readonly PasteEntry[];
}

/** A message as the server is given it. */
export interface SentMessage {
  /** Its own: the server takes a message only once under the same id. */
  readonly id: string;
  /** With the pasted text in place of its chips. */
  readonly text: string;
  readonly attachments: readonly Attachment[];
}

export interface AppState {
  readonly connection: ConnectionState;
  readonly serverUrl: string;
  readonly shell: ShellSnapshot;
  readonly thread: ThreadSnapshot | null;
  readonly liveOutput: Readonly<Record<string, string>>;
  readonly collapsed: ReadonlySet<string>;
  /** Groups the owner opened, and output, tool results and diffs shown in full. */
  readonly expanded: ReadonlySet<string>;
  readonly focus: Focus;
  /** The full-screen section on show; `thread` is the conversation. */
  readonly screen: ScreenId;
  readonly sidebarIndex: number;
  readonly sidebarHidden: boolean;
  readonly draft: TextInput;
  /** Files attached to the next message. */
  readonly attachments: readonly Attachment[];
  /** Long pastes folded into placeholder chips in the draft. */
  readonly pastes: readonly PasteEntry[];
  /** What was put back in the prompt after it was sent, until the prompt is sent or emptied. */
  readonly returnedMessages: readonly SentMessage[];
  /** Rows scrolled away from the newest line; 0 follows the tail. */
  readonly scrollFromBottom: number;
  readonly modal: Modal | null;
  readonly toast: Toast | null;
  readonly frame: number;
  readonly keybindings: Readonly<Record<string, string | null>>;
  /** The chosen thread until its conversation has arrived. */
  readonly openingThreadId: string | null;
  readonly loadingOlder: boolean;
  /** What the open question got so far, by the id of its part. */
  readonly answers: Readonly<Record<string, PartAnswer>>;
  /** Which question of the open request the composer is answering. */
  readonly questionIndex: number;
  /** The prompt was not empty when the open question came, so its words are no answer. */
  readonly isDraftMessage: boolean;
  /** Such a message was put aside, and comes back when the question is closed. */
  readonly isMessageAside: boolean;
  /** Highlighted option of the approval card. */
  readonly dockIndex: number;
  /** Highlighted row of the slash menu. */
  readonly slashIndex: number;
  /** The project the workbench was launched in (the folder `uriel` ran from), when known. */
  readonly launchProjectId: string | null;
  /** The directory `uriel` ran from. */
  readonly launchCwd: string | null;
  /** The provider the owner prefers in preferences, used to label an empty composer. */
  readonly preferredProfileId: string | null;
}

export const EMPTY_SHELL: ShellSnapshot = {
  projects: [],
  threads: [],
  teamRuns: [],
  providers: [],
};

export function createAppState(options: {
  readonly serverUrl: string;
  readonly connection?: ConnectionState;
  readonly keybindings?: Readonly<Record<string, string | null>>;
}): AppState {
  return {
    connection: options.connection ?? "disconnected",
    serverUrl: options.serverUrl,
    shell: EMPTY_SHELL,
    thread: null,
    liveOutput: {},
    collapsed: new Set<string>(),
    expanded: new Set<string>(),
    focus: "composer",
    screen: "thread",
    sidebarIndex: 0,
    sidebarHidden: false,
    draft: createTextInput(),
    attachments: [],
    pastes: [],
    returnedMessages: [],
    scrollFromBottom: 0,
    modal: null,
    toast: null,
    frame: 0,
    keybindings: options.keybindings ?? {},
    openingThreadId: null,
    loadingOlder: false,
    answers: {},
    questionIndex: 0,
    isDraftMessage: false,
    isMessageAside: false,
    dockIndex: 0,
    slashIndex: 0,
    launchProjectId: null,
    launchCwd: null,
    preferredProfileId: null,
  };
}

export interface SidebarRow {
  readonly kind: "header" | "thread";
  readonly label: string;
  readonly count: number;
  readonly thread: Thread | null;
}

function byRecency(a: Thread, b: Thread): number {
  return b.updatedAt.localeCompare(a.updatedAt);
}

function ordered(threads: readonly Thread[]): Thread[] {
  const explicit = threads.filter((thread) => thread.sortOrder > 0);
  const rest = threads.filter((thread) => thread.sortOrder <= 0);
  explicit.sort((a, b) => a.sortOrder - b.sortOrder);
  rest.sort(byRecency);
  return [...explicit, ...rest];
}

function isWorking(thread: Thread): boolean {
  return thread.status === "running" || thread.status === "starting" || thread.status === "waiting";
}

/**
 * The sidebar in the order the owner sees it: work in flight, pinned threads, scratch threads,
 * then one group per project, then snoozed and settled. Archived threads never appear.
 */
export function sidebarRows(shell: ShellSnapshot): SidebarRow[] {
  const active = shell.threads.filter((thread) => !thread.archived);
  const groups: { label: string; threads: Thread[] }[] = [];

  const working = active.filter(isWorking);
  if (working.length > 0) groups.push({ label: "Working", threads: ordered(working) });

  const pinned = active.filter((thread) => thread.pinned && !isWorking(thread));
  if (pinned.length > 0) groups.push({ label: "Pinned", threads: ordered(pinned) });

  const scratch = active.filter((thread) => thread.scratch && !thread.pinned && !isWorking(thread));
  if (scratch.length > 0) groups.push({ label: "Scratch", threads: ordered(scratch) });

  const projects = [...shell.projects].sort((a, b) => a.name.localeCompare(b.name));
  for (const project of projects) {
    const threads = active.filter(
      (thread) =>
        thread.projectId === project.id &&
        !thread.pinned &&
        !thread.scratch &&
        !isWorking(thread) &&
        thread.lifecycle === "active",
    );
    if (threads.length > 0) groups.push({ label: project.name, threads: ordered(threads) });
  }

  const snoozed = active.filter((thread) => thread.lifecycle === "snoozed");
  if (snoozed.length > 0) groups.push({ label: "Snoozed", threads: ordered(snoozed) });

  const settled = active.filter((thread) => thread.lifecycle === "settled");
  if (settled.length > 0) groups.push({ label: "Settled", threads: ordered(settled) });

  // A thread whose project is gone, or which matches no section, still has to be reachable.
  const placed = new Set(groups.flatMap((group) => group.threads.map((thread) => thread.id)));
  const loose = active.filter((thread) => !placed.has(thread.id));
  if (loose.length > 0) groups.push({ label: "No project", threads: ordered(loose) });

  const rows: SidebarRow[] = [];
  for (const group of groups) {
    rows.push({ kind: "header", label: group.label, count: group.threads.length, thread: null });
    for (const thread of group.threads) {
      rows.push({ kind: "thread", label: thread.title || "Untitled", count: 0, thread });
    }
  }
  return rows;
}

/** The selectable threads in display order, which is what `sidebarIndex` counts. */
export function sidebarThreads(shell: ShellSnapshot): Thread[] {
  return sidebarRows(shell)
    .filter((row) => row.thread !== null)
    .map((row) => row.thread as Thread);
}

export function selectedThread(state: AppState): Thread | null {
  const threads = sidebarThreads(state.shell);
  if (threads.length === 0) return null;
  const index = Math.max(0, Math.min(state.sidebarIndex, threads.length - 1));
  return threads[index] ?? null;
}

export function projectFor(shell: ShellSnapshot, thread: Thread | null): Project | null {
  if (thread?.projectId === null || thread?.projectId === undefined) return null;
  return shell.projects.find((project) => project.id === thread.projectId) ?? null;
}

/** The first request still waiting for an answer, oldest first. */
export function openRequest(state: AppState): RequestState | null {
  const requests = state.thread?.requests ?? [];
  const open = requests
    .filter((request) => request.status === "open")
    .sort((a, b) => a.request.openedAt.localeCompare(b.request.openedAt));
  return open[0] ?? null;
}

export function latestRun(state: AppState): Run | null {
  const runs = state.thread?.runs ?? [];
  if (runs.length === 0) return null;
  return [...runs].sort((a, b) => b.ordinal - a.ordinal)[0] ?? null;
}

/** True while the thread is doing something, which drives the spinner and the composer hint. */
export function threadBusy(state: AppState): boolean {
  const thread = state.thread?.thread;
  if (thread === undefined) return false;
  return thread.status === "running" || thread.status === "starting" || thread.status === "waiting";
}

/**
 * How many agents of the open thread work in the background. They can go on after their turn, and
 * only Stop ends them then. A server that does not count them leaves it to their cards.
 */
export function agentsAtWork(state: AppState): number {
  if (state.thread === null) return 0;
  const { thread, items } = state.thread;
  return (
    thread.agentsAtWork ??
    items.filter(({ item }) => item.type === "subagent" && item.status === "running").length
  );
}

export function withShell(state: AppState, shell: ShellSnapshot): AppState {
  return { ...state, shell };
}

export function withShellEvent(state: AppState, event: ShellEvent): AppState {
  const shell = applyShellEvent(state.shell, event);
  return { ...state, shell };
}

export function withThreadSnapshot(state: AppState, thread: ThreadSnapshot): AppState {
  return { ...state, thread, openingThreadId: null, liveOutput: {} };
}

export function withThreadEvent(state: AppState, event: ThreadEvent): AppState {
  if (state.thread === null) return state;
  const next = applyThreadEvent(state.thread, event);
  if (next === null) return { ...state, thread: null };
  return { ...state, thread: next, liveOutput: stillNeeded(state.liveOutput, event) };
}

/**
 * A finished command shows its stored preview, a finished thought or reply its stored text, so
 * their live output can be let go.
 */
function stillNeeded(
  liveOutput: AppState["liveOutput"],
  event: ThreadEvent,
): AppState["liveOutput"] {
  if (event.type !== "item.upserted") return liveOutput;
  const { item } = event;
  if (liveOutput[item.id] === undefined || !isStoredInFull(item)) return liveOutput;
  return Object.fromEntries(Object.entries(liveOutput).filter(([key]) => key !== item.id));
}

function isStoredInFull(item: TurnItem): boolean {
  if (item.type === "reasoning" || item.type === "assistant_message") return !item.streaming;
  if (item.type !== "command") return false;
  return item.status !== "running" && item.status !== "pending" && Boolean(item.outputPreview);
}

/**
 * Appends command output. The server sends whole chunks; a `replace` mode resets the buffer first,
 * which is how a reopened subscription starts clean.
 */
export function withOutput(
  state: AppState,
  itemId: string,
  text: string,
  mode: "replace" | "append",
): AppState {
  const current = mode === "replace" ? "" : (state.liveOutput[itemId] ?? "");
  return { ...state, liveOutput: { ...state.liveOutput, [itemId]: appendTail(current, text) } };
}

export function toggleCollapsed(state: AppState, itemId: string): AppState {
  const next = new Set(state.collapsed);
  if (next.has(itemId)) next.delete(itemId);
  else next.add(itemId);
  return { ...state, collapsed: next };
}

export function moveSidebar(state: AppState, delta: number): AppState {
  const count = sidebarThreads(state.shell).length;
  if (count === 0) return state;
  const index = Math.max(0, Math.min(count - 1, state.sidebarIndex + delta));
  return { ...state, sidebarIndex: index };
}

export function toast(state: AppState, kind: Toast["kind"], text: string, at: number): AppState {
  return { ...state, toast: { kind, text, at } };
}

const TOAST_MS = 6_000;

/** The toast to draw, or null once it has aged out. */
export function activeToast(state: AppState, now: number): Toast | null {
  if (state.toast === null) return null;
  return now - state.toast.at < TOAST_MS ? state.toast : null;
}
