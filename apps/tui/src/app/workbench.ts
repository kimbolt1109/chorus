import { existsSync } from "node:fs";
import { PassThrough } from "node:stream";
import { emitKeypressEvents, type Key } from "node:readline";

import {
  needsDeliberateApproval,
  describeLightThread,
  lightModeOf,
  type PermissionMode,
  type Run,
  whenLightCounts,
} from "@chorus/core";

import type { StartedServer } from "@/bootstrap/serverProcess.js";
import type { UrielClient } from "@/client/urielClient.js";
import { openInBrowser } from "@/bootstrap/browser.js";
import { readClipboard, type ClipboardContent } from "@/bootstrap/clipboard.js";
import type { TuiConfig } from "@/config.js";
import type { attachTui } from "@/terminalAttach.js";
import {
  CURSOR_HIDE,
  CURSOR_SHOW,
  enterAltScreen,
  leaveAltScreen,
  MOUSE_ON,
  moveCursor,
  SYNC_BEGIN,
  SYNC_END,
} from "@/ui/ansi.js";
import { diffFrames, type Frame } from "@/ui/frame.js";
import { applyPaste, looksLikeImagePath } from "@/ui/paste.js";
import { createTheme, type Theme } from "@/ui/theme.js";
import {
  backspace,
  clearDraft,
  createTextInput,
  deleteForward,
  insertText,
  isBlank,
  killToLineEnd,
  killToLineStart,
  moveDown,
  moveLeft,
  moveLineEnd,
  moveLineStart,
  moveRight,
  moveUp,
  moveWordLeft,
  moveWordRight,
  setText,
  deleteWordBefore,
  type TextInput,
} from "@/ui/textInput.js";
import { createActions, keyContext, type Actions } from "./actions.js";
import { deleteThreadQuestion } from "./deleteThread.js";
import { editInEditor, keepEdit } from "./editor.js";
import { findInTranscript } from "./find.js";
import { resumeThreads, threadFolder, type LaunchMode } from "./launch.js";
import { forgetErased } from "./promptDraft.js";
import { createRemember } from "./remember.js";
import { revertTurnQuestion } from "./revertTurn.js";
import { serverLostNotice } from "./serverLost.js";
import { nextFocus, resolveKey, type Command, type EditOp, type KeyStroke } from "./keymap.js";
import {
  activeToast,
  agentsAtWork,
  createAppState,
  latestRun,
  openRequest,
  sidebarThreads,
  threadBusy,
  toast,
  type AppState,
  type FormFieldSpec,
  type Modal,
  type NewThreadDraft,
} from "./state.js";
import { runTerminal } from "./terminalSession.js";
import { createMouseFilter, detectMouse, type MouseInput } from "@/ui/mouse.js";
import type { Fold } from "@/views/transcript.js";
import { slashMatches, takesArgument } from "@/views/composer.js";
import { dockChoices, REFUSAL } from "@/views/dock.js";
import { FRAME_MS, overlaySize, renderLayout, type LayoutResult } from "@/views/layout.js";
import {
  adjustDraftField,
  filterModels,
  maxModalOffset,
  modelRows,
  newThreadModels,
  newThreadProjects,
  newThreadProviders,
  nextDiffScope,
  paletteRows,
  SECTIONS,
} from "@/views/overlays.js";
import { workspaceFor } from "./screens/listScreen.js";
import { createTeamsScreen } from "./screens/teams.js";
import { createCouncilsScreen } from "./screens/councils.js";
import { createLayersScreen } from "./screens/layers.js";
import { createPlaybookScreen } from "./screens/playbook.js";
import { createAutomationStore } from "./screens/automationStore.js";
import { createWorkflowsScreen } from "./screens/workflows.js";
import { createSchedulesScreen } from "./screens/schedules.js";
import { createTimersScreen } from "./screens/timers.js";
import { createUsageScreen } from "./screens/usage.js";
import { createSettingsScreen } from "./screens/settings.js";
import { createFilesScreen, createPullRequestsScreen } from "./screens/workspace.js";
import type { Screen, ScreenHost } from "./screens/types.js";

export interface WorkbenchDeps {
  readonly client: UrielClient;
  readonly config: TuiConfig;
  readonly stdin?: NodeJS.ReadStream;
  readonly stdout?: NodeJS.WriteStream;
  readonly attachFn?: typeof attachTui;
  readonly theme?: Theme;
  readonly now?: () => number;
  /** The directory `uriel` was run from; undefined keeps the old "open the newest thread" start. */
  readonly cwd?: string;
  readonly launchMode?: LaunchMode;
  readonly launchThreadId?: string;
  /** Clipboard reader for Ctrl+V / Alt+V; tests inject a fake. */
  readonly readClipboardFn?: () => Promise<ClipboardContent>;
  /** Set when this process started or joined the server: tells when that server is gone. */
  readonly onServerLost?: StartedServer["onLost"];
}

export interface Workbench {
  readonly actions: Actions;
  state(): AppState;
  render(screen: { width: number; height: number }): Frame;
  handleKey(key: KeyStroke): Promise<"quit" | "continue">;
  handleMouse(input: MouseInput): Promise<void>;
  /** Routes a bracketed paste or clipboard text into the composer (folding long pastes). */
  handlePaste(text: string): Promise<void>;
  run(): Promise<void>;
  stop(): void;
}

const WHEEL_ROWS = 3;
/** How long the home flame keeps moving after the last key, so an idle terminal costs nothing. */
const HOME_MOTION_MS = 20_000;
/** A request this new cannot be answered yet: the key was meant for whatever was there before. */
const REQUEST_GRACE_MS = 500;

function isStreaming(state: AppState): boolean {
  return (state.thread?.items ?? []).some(
    (entry) =>
      (entry.item.type === "assistant_message" || entry.item.type === "reasoning") &&
      entry.item.streaming,
  );
}

/** Applies one edit operation to a text input. */
export function applyEdit(input: TextInput, op: EditOp): TextInput {
  switch (op) {
    case "backspace":
      return backspace(input);
    case "delete":
      return deleteForward(input);
    case "left":
      return moveLeft(input);
    case "right":
      return moveRight(input);
    case "wordLeft":
      return moveWordLeft(input);
    case "wordRight":
      return moveWordRight(input);
    case "lineStart":
      return moveLineStart(input);
    case "lineEnd":
      return moveLineEnd(input);
    case "up":
      return moveUp(input);
    case "down":
      return moveDown(input);
    case "wordDelete":
      return deleteWordBefore(input);
    case "killStart":
      return killToLineStart(input);
    case "killEnd":
      return killToLineEnd(input);
    case "newline":
      return insertText(input, "\n");
    case "clear":
      return clearDraft(input);
  }
}

/** The modal a fresh `/new` opens, with the launch project, last provider and mode preselected. */
export function newThreadModal(state: AppState, actions: Actions): Modal {
  const defaults = actions.defaults();
  const providers = newThreadProviders(state);
  const projects = newThreadProjects(state);
  const profileIndex = Math.max(
    0,
    providers.findIndex((entry) => entry.profile.id === defaults.profileId),
  );
  const launchProjectIndex = projects.findIndex((project) => project.id === state.launchProjectId);
  return {
    kind: "newThread",
    draft: {
      field: 0,
      projectIndex: launchProjectIndex >= 0 ? launchProjectIndex : 0,
      profileIndex,
      modelIndex: 0,
      mode: defaults.mode,
      worktree: false,
      light: false,
      title: "",
    },
  };
}

export function createWorkbench(deps: WorkbenchDeps): Workbench {
  const { client, config } = deps;
  const now = deps.now ?? Date.now;
  const theme = deps.theme ?? createTheme({ noColor: config.noColor, env: config.env });
  const mouse = detectMouse(config.env);
  let state = createAppState({ serverUrl: config.serverUrl, connection: client.state });
  let previousFrame: Frame | null = null;
  let quitRequested = false;
  let resolveQuit: (() => void) | null = null;
  let suspended = false;
  let paintSoon: () => void = () => {};
  const listeners = new Set<() => void>();

  let screenSize = { width: 100, height: 32 };
  let lastKeyAt = now();
  let requestId: string | null = null;
  let requestSeenAt = 0;
  /** What a request had got when it left the screen, for an owner who comes back to its thread. */
  const begun = new Map<
    string,
    Pick<AppState, "questionIndex" | "answers"> & { readonly written: string | null }
  >();
  /** The words in the prompt were written as an answer to the open request on an earlier visit. */
  let isAnswerBegun = false;
  /** The turn the open question names: a newer one can start before it is answered. */
  let reverting: Run | null = null;

  function set(updater: (previous: AppState) => AppState): void {
    state = forgetErased(updater(state));
    const nextRequest = openRequest(state)?.request.id ?? null;
    if (nextRequest !== requestId) {
      const closed = requestId;
      if (closed !== null) {
        const { questionIndex, answers, isDraftMessage, draft } = state;
        begun.set(closed, { questionIndex, answers, written: isDraftMessage ? null : draft.text });
      }
      requestId = nextRequest;
      requestSeenAt = now();
      const earlier = requestId === null ? undefined : begun.get(requestId);
      isAnswerBegun = !isBlank(state.draft) && earlier?.written === state.draft.text;
      const { questionIndex, answers } = earlier ?? { questionIndex: 0, answers: {} };
      state = { ...state, dockIndex: 0, questionIndex, answers };
      if (closed !== null) actions.questions.close(closed);
    }
    // Words begun before the question could be read are a message, for as long as any are left.
    const isDraftMessage =
      requestId !== null &&
      !isBlank(state.draft) &&
      (state.isDraftMessage || (!isAnswerBegun && now() - requestSeenAt < REQUEST_GRACE_MS));
    if (isDraftMessage !== state.isDraftMessage) state = { ...state, isDraftMessage };
    for (const listener of [...listeners]) listener();
  }

  const unsubscribeConnection = client.onStateChange((connection) => {
    set((previous) => ({ ...previous, connection }));
    if (connection === "open") void startStreams();
  });

  deps.onServerLost?.((reason, next) => {
    client.close();
    actions.questions.returnMessage();
    const hasDraft = state.draft.text.trim() !== "" || state.attachments.length > 0;
    set((previous) => ({
      ...previous,
      toast: null,
      modal: serverLostNotice(reason, hasDraft, next),
    }));
  });

  const actions = createActions({
    client,
    getState: () => state,
    setState: set,
    env: config.env,
    ...(deps.attachFn === undefined ? {} : { attachFn: deps.attachFn }),
    ...(deps.cwd === undefined ? {} : { launchCwd: deps.cwd }),
    ...(deps.launchMode === undefined ? {} : { launchMode: deps.launchMode }),
    ...(deps.launchThreadId === undefined ? {} : { launchThreadId: deps.launchThreadId }),
    now,
  });

  /** Shell and thread streams start once, on the first successful connection. */
  let started = false;
  async function startStreams(): Promise<void> {
    if (started) return;
    started = true;
    try {
      const outcome = await actions.start();
      if (outcome.openResumePicker) {
        set((previous) => ({
          ...previous,
          modal: { kind: "resume", query: createTextInput(), index: 0 },
        }));
      }
    } catch (error) {
      started = false;
      set((previous) =>
        toast(previous, "danger", error instanceof Error ? error.message : String(error), now()),
      );
    }
  }

  // ---------------------------------------------------------------------
  // Sections
  // ---------------------------------------------------------------------

  const host: ScreenHost = {
    client,
    state: () => state,
    set,
    toast: (kind, text) => {
      set((previous) => toast(previous, kind, text, now()));
    },
    openThread: async (threadId) => {
      screens[state.screen]?.leave();
      set((previous) => ({ ...previous, screen: "thread" }));
      await actions.openThread(threadId);
    },
    openModal: (modal) => set((previous) => ({ ...previous, modal })),
    closeScreen: () => {
      const active = screens[state.screen];
      active?.leave();
      set((previous) => ({ ...previous, screen: "thread", modal: null }));
    },
    prompt: (title, label, command, initial = "") => {
      set((previous) => ({
        ...previous,
        modal: {
          kind: "prompt",
          title,
          label,
          command,
          value: createTextInput(initial),
        },
      }));
    },
    form: (title, fields, command) => {
      const values: Record<string, string> = {};
      for (const field of fields) values[field.key] = field.value ?? "";
      set((previous) => ({
        ...previous,
        modal: { kind: "form", title, command, fields, index: 0, values },
      }));
    },
    workspace: () => workspaceFor(state),
    theme: () => theme,
    editText: (title, initial) => editText(title, initial),
    keepEdit,
    openUrl: (url) => {
      if (!openInBrowser(url, config.env)) {
        host.toast("danger", "That is not a web address, so it was not opened.");
      }
    },
    repaint: () => paintSoon(),
    now,
  };

  const remember = createRemember(host, now);
  const screens: Partial<Record<AppState["screen"], Screen>> = {};
  const automation = createAutomationStore(host);

  function screenFor(id: AppState["screen"]): Screen | undefined {
    if (id === "thread") return undefined;
    const existing = screens[id];
    if (existing !== undefined) return existing;
    switch (id) {
      case "teams":
        screens.teams = createTeamsScreen(host);
        break;
      case "councils":
        screens.councils = createCouncilsScreen(host);
        break;
      case "layers":
        screens.layers = createLayersScreen(host);
        break;
      case "playbook":
        screens.playbook = createPlaybookScreen(host);
        break;
      case "workflows":
        screens.workflows = createWorkflowsScreen(host, automation);
        break;
      case "schedules":
        screens.schedules = createSchedulesScreen(host, automation);
        break;
      case "timers":
        screens.timers = createTimersScreen(host);
        break;
      case "usage":
        screens.usage = createUsageScreen(host);
        break;
      case "settings":
        screens.settings = createSettingsScreen(host);
        break;
      case "files":
        screens.files = createFilesScreen(host);
        break;
      case "pullRequests":
        screens.pullRequests = createPullRequestsScreen(host);
        break;
      default:
        break;
    }
    return screens[id];
  }

  async function openScreen(id: AppState["screen"]): Promise<void> {
    if (id === "terminal") {
      await attachTerminal();
      return;
    }
    if (state.screen !== "thread") screens[state.screen]?.leave();
    set((previous) => ({ ...previous, screen: id, modal: null, focus: "composer" }));
    if (id === "thread") return;
    await screenFor(id)?.enter();
  }

  // ---------------------------------------------------------------------
  // Terminal and editor take over the real terminal
  // ---------------------------------------------------------------------

  async function attachTerminal(): Promise<void> {
    const stdin = deps.stdin ?? process.stdin;
    const stdout = deps.stdout ?? process.stdout;
    const thread = state.thread?.thread;
    const projectId = thread?.projectId ?? state.shell.projects[0]?.id ?? null;
    if (projectId === null && thread === undefined) {
      set((previous) =>
        toast(previous, "info", "Open a thread or add a project before opening a terminal.", now()),
      );
      return;
    }
    suspended = true;
    try {
      await runTerminal({
        client,
        stdin,
        stdout,
        projectId,
        ...(thread === undefined ? {} : { threadId: thread.id }),
        cols: stdout.columns ?? 100,
        rows: stdout.rows ?? 32,
        shouldStop: () => quitRequested,
      });
    } catch (error) {
      set((previous) =>
        toast(previous, "danger", error instanceof Error ? error.message : String(error), now()),
      );
    } finally {
      suspended = false;
      previousFrame = null;
      stdout.write(enterAltScreen() + (mouse ? MOUSE_ON : ""));
      paintSoon();
    }
  }

  async function editText(title: string, initial: string): Promise<string | null> {
    const stdin = deps.stdin ?? process.stdin;
    const stdout = deps.stdout ?? process.stdout;
    suspended = true;
    if (stdin.isTTY && stdin.setRawMode) stdin.setRawMode(false);
    stdout.write(leaveAltScreen());
    try {
      return await editInEditor(title, initial, config.env);
    } catch (error) {
      host.toast("danger", error instanceof Error ? error.message : String(error));
      return null;
    } finally {
      suspended = false;
      if (stdin.isTTY && stdin.setRawMode) stdin.setRawMode(true);
      previousFrame = null;
      stdout.write(enterAltScreen() + (mouse ? MOUSE_ON : ""));
      paintSoon();
    }
  }

  // ---------------------------------------------------------------------
  // Rendering
  // ---------------------------------------------------------------------

  function layout(screen: { width: number; height: number }): LayoutResult {
    screenSize = screen;
    const active = state.screen === "thread" ? undefined : screenFor(state.screen);
    return renderLayout({
      width: screen.width,
      height: screen.height,
      theme,
      now: now(),
      state,
      mouse,
      homeDir: config.env.USERPROFILE ?? config.env.HOME ?? "",
      ...(active === undefined
        ? {}
        : { screenBody: (width: number, height: number) => active.view(width, height) }),
    });
  }

  function renderWith(screen: { width: number; height: number }): Frame {
    return layout(screen).frame;
  }

  function isFoldOpen(fold: Fold): boolean {
    // Thoughts start open; everything else starts closed.
    return fold.kind === "thought" ? !state.collapsed.has(fold.id) : state.expanded.has(fold.id);
  }

  function setFolds(folds: readonly Fold[], open: boolean): void {
    const collapsed = new Set(state.collapsed);
    const expanded = new Set(state.expanded);
    for (const { id, kind } of folds) {
      if (kind === "thought") {
        if (open) collapsed.delete(id);
        else collapsed.add(id);
      } else if (open) expanded.add(id);
      else expanded.delete(id);
    }
    set((previous) => ({ ...previous, collapsed, expanded }));
  }

  /** Keeps a fold's first row where it was on screen, or at the top when that was above it. */
  function holdInPlace(fold: Fold): void {
    const scrollFromBottom = layout(screenSize).scrollTo(fold.id, Math.max(0, fold.start));
    if (scrollFromBottom !== null) set((previous) => ({ ...previous, scrollFromBottom }));
  }

  /** Opens or closes one fold. `fold` carries the screen rows it covers now. */
  function toggleFold(fold: Fold): void {
    setFolds([fold], !isFoldOpen(fold));
    holdInPlace(fold);
  }

  /** Opens every group, then everything inside them in full, then closes it all again. */
  function toggleAllFolds(): void {
    const { folds, visibleFolds } = layout(screenSize);
    const groups = folds.filter((fold) => fold.kind === "group");
    if (!groups.every(isFoldOpen)) setFolds(groups, true);
    else if (!folds.every(isFoldOpen)) setFolds(folds, true);
    else {
      set((previous) => ({
        ...previous,
        collapsed: new Set<string>(),
        expanded: new Set<string>(),
      }));
    }
    const anchor = visibleFolds[0];
    if (anchor !== undefined) holdInPlace(anchor);
  }

  /** The wheel scrolls whatever is in front; a click opens or closes the fold under it. */
  async function handleMouse(input: MouseInput): Promise<void> {
    lastKeyAt = now();
    const inConversation = state.modal === null && state.screen === "thread";
    if (input.kind !== "click") {
      const isUp = input.kind === "wheelUp";
      if (inConversation) scrollBy(isUp ? WHEEL_ROWS : -WHEEL_ROWS);
      else await handleKey({ name: isUp ? "up" : "down" });
      return;
    }
    if (!inConversation || slashMatches(state.draft, state.slashIndex).length > 0) return;
    const { visibleFolds, mainWidth } = layout(screenSize);
    const row = input.row - 1;
    const fold = visibleFolds.find((entry) =>
      entry.kind === "group" ? row === entry.start : row >= entry.start && row < entry.end,
    );
    if (fold !== undefined && input.col <= mainWidth) toggleFold(fold);
  }

  /** Moves the scroll position and keeps it inside the conversation, so no key press is wasted. */
  function scrollBy(delta: number): void {
    const { maxScroll } = layout(screenSize);
    set((previous) => ({
      ...previous,
      scrollFromBottom: Math.max(
        0,
        Math.min(maxScroll, Math.min(maxScroll, previous.scrollFromBottom) + delta),
      ),
    }));
  }

  // ---------------------------------------------------------------------
  // Modal handling
  // ---------------------------------------------------------------------

  function moveModal(delta: number): void {
    const modal = state.modal;
    if (modal === null) return;
    switch (modal.kind) {
      case "palette": {
        const count = paletteRows(state, modal.query).length;
        set((previous) => ({
          ...previous,
          modal:
            previous.modal?.kind === "palette"
              ? { ...previous.modal, index: clampIndex(previous.modal.index + delta, count) }
              : previous.modal,
        }));
        return;
      }
      case "models": {
        const rows = filterModels(modelRows(state.shell), modal.query.text);
        set((previous) => ({
          ...previous,
          modal:
            previous.modal?.kind === "models"
              ? { ...previous.modal, index: clampIndex(previous.modal.index + delta, rows.length) }
              : previous.modal,
        }));
        return;
      }
      case "help":
      case "notice":
      case "diff": {
        const limit = maxModalOffset(
          modal,
          overlaySize(modal, screenSize.width, screenSize.height),
        );
        const offset = Math.max(0, Math.min(limit, (modal.offset ?? 0) + delta));
        set((previous) => ({ ...previous, modal: { ...modal, offset } }));
        return;
      }
      case "find": {
        const count = modal.results.length;
        set((previous) => ({
          ...previous,
          modal:
            previous.modal?.kind === "find"
              ? { ...previous.modal, index: clampIndex(previous.modal.index + delta, count) }
              : previous.modal,
        }));
        return;
      }
      case "switcher":
        set((previous) => ({
          ...previous,
          modal:
            previous.modal?.kind === "switcher"
              ? {
                  ...previous.modal,
                  index: clampIndex(previous.modal.index + delta, SECTIONS.length),
                }
              : previous.modal,
        }));
        return;
      case "resume": {
        const count = resumeThreads(state.shell, state.launchProjectId, modal.query.text).length;
        set((previous) => ({
          ...previous,
          modal:
            previous.modal?.kind === "resume"
              ? { ...previous.modal, index: clampIndex(previous.modal.index + delta, count) }
              : previous.modal,
        }));
        return;
      }
      case "form":
        set((previous) => ({
          ...previous,
          modal:
            previous.modal?.kind === "form"
              ? {
                  ...previous.modal,
                  index: clampIndex(previous.modal.index + delta, previous.modal.fields.length),
                }
              : previous.modal,
        }));
        return;
      case "newThread": {
        const field = (((modal.draft.field + delta) % 6) + 6) % 6;
        const draft: NewThreadDraft = { ...modal.draft, field };
        set((previous) => ({ ...previous, modal: { kind: "newThread", draft } }));
        return;
      }
      default:
        return;
    }
  }

  /** Changes the value of the wizard's focused field. */
  function changeWizardField(delta: 1 | -1): void {
    set((previous) => {
      const modal = previous.modal;
      if (modal?.kind !== "newThread") return previous;
      const counts = {
        projects: newThreadProjects(previous).length,
        providers: newThreadProviders(previous).length,
        models: newThreadModels(previous, modal.draft.profileIndex).length,
      };
      return {
        ...previous,
        modal: { kind: "newThread", draft: adjustDraftField(modal.draft, delta, counts) },
      };
    });
  }

  function findModal(query: TextInput): Modal {
    const hits = findInTranscript(state.thread, query.text, state.liveOutput);
    return {
      kind: "find",
      query,
      index: 0,
      results: hits.map((hit) => `${hit.label}: ${hit.text}`),
      itemIds: hits.map((hit) => hit.itemId),
    };
  }

  function editModalText(command: Extract<Command, { kind: "edit" | "insert" }>): void {
    set((previous) => {
      const modal = previous.modal;
      if (modal === null) return previous;
      if (modal.kind === "palette" || modal.kind === "models" || modal.kind === "resume") {
        const query =
          command.kind === "insert"
            ? insertText(modal.query, command.text)
            : applyEdit(modal.query, command.op);
        return { ...previous, modal: { ...modal, query, index: 0 } };
      }
      if (modal.kind === "prompt") {
        const value =
          command.kind === "insert"
            ? insertText(modal.value, command.text)
            : applyEdit(modal.value, command.op);
        return { ...previous, modal: { ...modal, value } };
      }
      if (modal.kind === "find") {
        const query =
          command.kind === "insert"
            ? insertText(modal.query, command.text)
            : applyEdit(modal.query, command.op);
        return { ...previous, modal: findModal(query) };
      }
      if (modal.kind === "form") {
        const field = modal.fields[modal.index];
        if (field === undefined) return previous;
        if (field.kind !== "text" && field.kind !== "secret") return previous;
        const current = modal.values[field.key] ?? "";
        const input = createTextInput(current);
        const next =
          command.kind === "insert"
            ? insertText(input, command.text)
            : applyEdit(input, command.op);
        return {
          ...previous,
          modal: { ...modal, values: { ...modal.values, [field.key]: next.text } },
        };
      }
      return previous;
    });
  }

  /** Left/Right (and Space) change a choice or a toggle in a form. */
  function changeFormField(direction: -1 | 1 | 0): void {
    set((previous) => {
      const modal = previous.modal;
      if (modal?.kind !== "form") return previous;
      const field = modal.fields[modal.index];
      if (field === undefined) return previous;
      const current = modal.values[field.key] ?? "";
      if (field.kind === "toggle") {
        return {
          ...previous,
          modal: {
            ...modal,
            values: { ...modal.values, [field.key]: current === "true" ? "false" : "true" },
          },
        };
      }
      if (field.kind !== "choice") return previous;
      const choices = field.choices ?? [];
      if (choices.length === 0) return previous;
      const index = Math.max(0, choices.indexOf(current));
      const step = direction === 0 ? 1 : direction;
      const next = choices[(index + step + choices.length) % choices.length] ?? current;
      return { ...previous, modal: { ...modal, values: { ...modal.values, [field.key]: next } } };
    });
  }

  async function acceptModal(): Promise<void> {
    const modal = state.modal;
    if (modal === null) return;
    switch (modal.kind) {
      case "palette": {
        const rows = paletteRows(state, modal.query);
        const row = rows[Math.max(0, Math.min(modal.index, rows.length - 1))];
        set((previous) => ({ ...previous, modal: null }));
        if (row !== undefined) await runAction(row.id);
        return;
      }
      case "models": {
        const rows = filterModels(modelRows(state.shell), modal.query.text);
        const row = rows[Math.max(0, Math.min(modal.index, rows.length - 1))];
        set((previous) => ({ ...previous, modal: null }));
        if (row !== undefined) {
          await actions.setModel(row.profileId, {
            model: row.model,
            ...(row.effort === null ? {} : { effort: row.effort }),
          });
        }
        return;
      }
      case "newThread":
        await createFromModal();
        return;
      case "confirm":
        set((previous) => ({ ...previous, modal: null }));
        await dispatchSubmit(modal.command, "", undefined);
        return;
      case "prompt": {
        const value = modal.value.text;
        set((previous) => ({ ...previous, modal: null }));
        await dispatchSubmit(modal.command, value, undefined);
        return;
      }
      case "form": {
        const field = modal.fields[modal.index];
        const isLast = modal.index >= modal.fields.length - 1;
        if (!isLast) {
          moveModal(1);
          return;
        }
        const command = modal.command;
        const values = { ...modal.values };
        set((previous) => ({ ...previous, modal: null }));
        await dispatchSubmit(command, "", values);
        void field;
        return;
      }
      case "switcher": {
        const section = SECTIONS[Math.max(0, Math.min(modal.index, SECTIONS.length - 1))];
        set((previous) => ({ ...previous, modal: null }));
        if (section !== undefined) await openScreen(section.id as AppState["screen"]);
        return;
      }
      case "resume": {
        const threads = resumeThreads(state.shell, state.launchProjectId, modal.query.text);
        const chosen = threads[Math.max(0, Math.min(modal.index, threads.length - 1))];
        set((previous) => ({ ...previous, modal: null }));
        if (chosen !== undefined) await actions.openThread(chosen.id);
        return;
      }
      case "find": {
        const itemId = modal.itemIds[modal.index];
        const group = itemId === undefined ? null : layout(screenSize).groupOf(itemId);
        if (group !== null) {
          set((previous) => ({ ...previous, expanded: new Set(previous.expanded).add(group) }));
        }
        const target = itemId === undefined ? null : layout(screenSize).scrollTo(itemId);
        set((previous) => ({
          ...previous,
          modal: null,
          ...(target === null ? {} : { scrollFromBottom: target, focus: "transcript" as const }),
        }));
        return;
      }
      default:
        set((previous) => ({ ...previous, modal: null }));
        return;
    }
  }

  async function dispatchSubmit(
    command: string,
    value: string,
    values: Readonly<Record<string, string>> | undefined,
  ): Promise<void> {
    const active = state.screen === "thread" ? undefined : screens[state.screen];
    if (active?.submit !== undefined) {
      await active.submit(command, value, values);
      return;
    }
    await runAction(command);
  }

  async function handleModalCommand(command: Command): Promise<void> {
    if (command.kind === "quit") {
      quitRequested = true;
      resolveQuit?.();
      return;
    }
    if (command.kind === "modal") {
      switch (command.action) {
        case "cancel":
          set((previous) => ({ ...previous, modal: null }));
          return;
        case "accept":
          await acceptModal();
          return;
        case "next":
          moveModal(1);
          return;
        case "prev":
          moveModal(-1);
          return;
        case "pageUp":
          moveModal(-10);
          return;
        case "pageDown":
          moveModal(10);
          return;
        case "top":
          moveModal(-100000);
          return;
        case "bottom":
          moveModal(100000);
          return;
        case "toggle":
          if (state.modal?.kind === "newThread") changeWizardField(1);
          else changeFormField(0);
          return;
        case "back":
          moveModal(-1);
          return;
      }
      return;
    }
    if (command.kind === "edit" || command.kind === "insert") {
      if (state.modal?.kind === "newThread") {
        if (command.kind === "edit") changeWizardField(command.op === "left" ? -1 : 1);
        return;
      }
      if (state.modal?.kind === "form") {
        const modal = state.modal;
        const field = modal.fields[modal.index];
        if (command.kind === "edit" && (command.op === "left" || command.op === "right")) {
          changeFormField(command.op === "left" ? -1 : 1);
          return;
        }
        if (field !== undefined && (field.kind === "text" || field.kind === "secret")) {
          editModalText(command);
        }
        return;
      }
      if (state.modal?.kind === "diff") {
        if (command.kind === "insert" && command.text === "]") {
          await actions.loadDiff(nextDiffScope(state.modal.scope));
        }
        return;
      }
      editModalText(command);
      return;
    }
    if (command.kind === "move") {
      moveModal(command.delta);
      return;
    }
  }

  async function createFromModal(): Promise<void> {
    const modal = state.modal;
    if (modal?.kind !== "newThread") return;
    const projects = newThreadProjects(state);
    const providers = newThreadProviders(state);
    const models = newThreadModels(state, modal.draft.profileIndex);
    const project = projects[modal.draft.projectIndex];
    const provider = providers[modal.draft.profileIndex];
    const model = models[modal.draft.modelIndex];
    if (provider === undefined || model === undefined) {
      actions.toast("danger", "Pick a provider and a model first.");
      return;
    }
    set((previous) => ({ ...previous, modal: null }));
    await actions.createThread({
      projectId: project?.id ?? null,
      profileId: provider.profile.id,
      model: { model: model.model, ...(model.effort === null ? {} : { effort: model.effort }) },
      mode: modal.draft.mode,
      worktree: modal.draft.worktree,
      light: modal.draft.light && provider.capabilities.lightThreads !== undefined,
    });
  }

  /** Switches the open thread between light and the owner's full setup. */
  async function toggleLight(): Promise<void> {
    const thread = state.thread?.thread;
    if (thread === undefined) {
      actions.toast("info", "Open a thread first, or choose Light for a new one with /new.");
      return;
    }
    const provider = state.shell.providers.find((entry) => entry.profile.id === thread.profileId);
    const mode = lightModeOf(thread, provider?.capabilities);
    if (provider === undefined || mode === undefined) {
      actions.toast("info", "This thread has no light mode.");
      return;
    }
    const light = thread.light !== true;
    const when = whenLightCounts(provider.capabilities);
    if (!(await actions.updateThread({ light }))) return;
    if (!light) {
      actions.toast("info", `Full setup ${when}.`);
      return;
    }
    set((previous) => ({
      ...previous,
      modal: {
        kind: "notice",
        title: `Light ${when}`,
        rows: [describeLightThread(mode)],
      },
    }));
  }

  // ---------------------------------------------------------------------
  // Actions shared by the palette, slashes and confirms
  // ---------------------------------------------------------------------

  async function runAction(id: string): Promise<void> {
    switch (id) {
      case "newThread":
        set((previous) => ({ ...previous, modal: newThreadModal(previous, actions) }));
        return;
      case "models":
        set((previous) => ({
          ...previous,
          modal: { kind: "models", query: createTextInput(), index: 0 },
        }));
        return;
      case "diff":
        await actions.loadDiff("uncommitted");
        return;
      case "help":
        set((previous) => ({ ...previous, modal: { kind: "help", offset: 0 } }));
        return;
      case "sections":
        set((previous) => ({ ...previous, modal: { kind: "switcher", index: 0 } }));
        return;
      case "fork":
        await actions.forkThread();
        return;
      case "pin": {
        const thread = state.thread?.thread;
        if (thread !== undefined) await actions.updateThread({ pinned: !thread.pinned });
        return;
      }
      case "light":
        await toggleLight();
        return;
      case "settle": {
        const thread = state.thread?.thread;
        if (thread !== undefined) {
          const reopen = thread.lifecycle === "settled";
          if (await actions.updateThread({ lifecycle: reopen ? "active" : "settled" })) {
            actions.toast("info", reopen ? "Reopened." : "Settled.");
          }
        }
        return;
      }
      case "archive":
        set((previous) => ({
          ...previous,
          modal: {
            kind: "confirm",
            title: "Archive this thread?",
            body: "It leaves the sidebar and keeps its history.",
            label: "Archive",
            command: "archiveDo",
            argument: null,
          },
        }));
        return;
      case "archiveDo":
        if (await actions.updateThread({ archived: true })) actions.toast("success", "Archived.");
        return;
      case "revert": {
        const run = latestRun(state);
        reverting = run;
        if (run === null) {
          actions.toast("info", "This thread has no turn to revert.");
          return;
        }
        set((previous) => ({ ...previous, modal: revertTurnQuestion(run) }));
        return;
      }
      case "revertDo":
        if (reverting !== null) await actions.revertTurn(reverting);
        return;
      case "delete": {
        const thread = state.thread?.thread;
        if (thread !== undefined) {
          set((previous) => ({ ...previous, modal: deleteThreadQuestion(thread) }));
        }
        return;
      }
      case "rememberDo":
        await remember.write();
        return;
      case "deleteDo":
        if (await actions.deleteThread()) actions.toast("success", "Deleted.");
        return;
      case "sidebar":
        set((previous) => ({ ...previous, sidebarHidden: !previous.sidebarHidden }));
        return;
      case "quit":
        quitRequested = true;
        resolveQuit?.();
        return;
      case "teams":
      case "councils":
      case "layers":
      case "playbook":
      case "workflows":
      case "schedules":
      case "timers":
      case "usage":
      case "settings":
      case "files":
      case "pullRequests":
      case "terminal":
        await openScreen(id as AppState["screen"]);
        return;
      default:
        if (id.startsWith("thread:")) await actions.openThread(id.slice("thread:".length));
        return;
    }
  }

  async function handleDock(action: Extract<Command, { kind: "dock" }>["action"]): Promise<void> {
    const request = openRequest(state);
    if (request === null) return;
    if (request.request.kind === "approval") {
      const thread = state.thread?.thread;
      const folder = thread === undefined ? null : threadFolder(state.shell.projects, thread);
      const isDeliberate = needsDeliberateApproval(request.request, folder);
      if (isDeliberate && (action === "allow_once" || action === "allow_always")) {
        actions.toast("info", "This leaves the project or the sandbox. Choose with →, then enter.");
        return;
      }
      if (
        action === "allow_once" ||
        action === "allow_always" ||
        action === "reject_once" ||
        action === "reject_always"
      ) {
        const option = request.request.options.find((candidate) => candidate.kind === action);
        if (option === undefined) {
          actions.toast("info", "That choice is not offered here.");
          return;
        }
        await actions.decide(request, { type: "option", optionId: option.id });
        return;
      }
      if (action === "decline") {
        await actions.decide(request, { type: "decline", note: "Denied from the terminal" });
        return;
      }
      const options = dockChoices(request.request, folder);
      if (action === "next" || action === "prev") {
        const step = action === "next" ? 1 : -1;
        set((previous) => ({
          ...previous,
          dockIndex: clampIndex(previous.dockIndex + step, options.length),
        }));
        return;
      }
      const chosen = action === "submit" ? options[state.dockIndex] : undefined;
      if (chosen === REFUSAL) await handleDock("decline");
      else if (chosen !== undefined) {
        await actions.decide(request, { type: "option", optionId: chosen.id });
      }
      return;
    }

    if (typeof action === "object") actions.questions.pick(action.value);
    else if (action === "submit") await actions.questions.submit();
    else if (action === "aside") actions.questions.setMessageAside();
    else if (action === "next") actions.questions.move(1);
    else if (action === "prev") actions.questions.move(-1);
    else if (action === "skip") await actions.questions.skip();
  }

  const SLASH_MODES: Record<string, PermissionMode> = {
    "/plan": "plan",
    "/ask": "ask",
    "/edits": "edits",
    "/full": "full",
    "/auto": "auto",
  };

  const SLASH_SECTIONS: Record<string, AppState["screen"]> = {
    "/teams": "teams",
    "/councils": "councils",
    "/layer": "layers",
    "/layers": "layers",
    "/playbook": "playbook",
    "/learn": "playbook",
    "/workflows": "workflows",
    "/schedules": "schedules",
    "/timers": "timers",
    "/usage": "usage",
    "/settings": "settings",
    "/files": "files",
    "/pr": "pullRequests",
    "/terminal": "terminal",
  };

  async function runSlash(name: string, argument: string): Promise<boolean> {
    const mode = SLASH_MODES[name];
    if (mode !== undefined) {
      await actions.setMode(mode);
      actions.clearDraft();
      return true;
    }
    const section = SLASH_SECTIONS[name];
    if (section !== undefined) {
      actions.clearDraft();
      await openScreen(section);
      return true;
    }
    switch (name) {
      case "/model":
        actions.clearDraft();
        await runAction("models");
        return true;
      case "/new":
        actions.clearDraft();
        await runAction("newThread");
        return true;
      case "/section":
        actions.clearDraft();
        await runAction("sections");
        return true;
      case "/resume":
        actions.clearDraft();
        set((previous) => ({
          ...previous,
          modal: { kind: "resume", query: createTextInput(), index: 0 },
        }));
        return true;
      case "/fork":
        actions.clearDraft();
        await actions.forkThread();
        return true;
      case "/diff":
        actions.clearDraft();
        await actions.loadDiff("uncommitted");
        return true;
      case "/revert":
        actions.clearDraft();
        await runAction("revert");
        return true;
      case "/attach":
        actions.clearDraft();
        if (argument === "") {
          actions.toast("info", "Usage: /attach <path>");
          return true;
        }
        await actions.uploadAttachment(argument);
        return true;
      case "/rename":
        actions.clearDraft();
        if (argument === "") actions.toast("info", "Usage: /rename <title>");
        else await actions.updateThread({ title: argument });
        return true;
      case "/remember":
        await remember.propose(argument);
        return true;
      case "/pin": {
        actions.clearDraft();
        const thread = state.thread?.thread;
        if (thread !== undefined) await actions.updateThread({ pinned: !thread.pinned });
        return true;
      }
      case "/light":
        actions.clearDraft();
        await runAction("light");
        return true;
      case "/settle":
        actions.clearDraft();
        await runAction("settle");
        return true;
      case "/archive":
        actions.clearDraft();
        await runAction("archive");
        return true;
      case "/delete":
        actions.clearDraft();
        await runAction("delete");
        return true;
      case "/usage-limits": {
        actions.clearDraft();
        const thread = state.thread?.thread;
        const entry = state.shell.providers.find((item) => item.profile.id === thread?.profileId);
        const windows = entry?.quota?.windows ?? [];
        set((previous) => ({
          ...previous,
          modal: {
            kind: "notice",
            title: "Usage limits",
            rows:
              windows.length === 0
                ? [`${entry?.profile.label ?? "This provider"} reports no usage windows.`]
                : [
                    entry?.profile.label ?? "",
                    ...windows.map(
                      (window) =>
                        `${window.label}: ${Math.round(window.usedPercent)}%${window.resetsAt === null ? "" : ` (resets ${new Date(window.resetsAt).toLocaleTimeString()})`}`,
                    ),
                  ],
          },
        }));
        return true;
      }
      case "/clear":
        actions.clearDraft();
        return true;
      case "/help":
        actions.clearDraft();
        await runAction("help");
        return true;
      case "/exit":
      case "/quit":
        await runAction("quit");
        return true;
      default:
        return false;
    }
  }

  // ---------------------------------------------------------------------
  // Paste
  // ---------------------------------------------------------------------

  /**
   * Takes pasted text: a lone local image path attaches the image, a long paste folds into a
   * `[Pasted text #N …]` chip, and short text is inserted at the caret. Text pasted into a modal
   * query goes to that query instead.
   */
  async function handlePaste(raw: string): Promise<void> {
    if (raw === "") return;
    const text = raw.replace(/\r\n?/g, "\n");
    if (state.modal !== null) {
      if (
        state.modal.kind === "palette" ||
        state.modal.kind === "models" ||
        state.modal.kind === "resume"
      ) {
        set((previous) => {
          const modal = previous.modal;
          if (
            modal === null ||
            (modal.kind !== "palette" && modal.kind !== "models" && modal.kind !== "resume")
          ) {
            return previous;
          }
          const query = insertText(modal.query, text.replace(/\n/g, " "));
          return { ...previous, modal: { ...modal, query, index: 0 } };
        });
      } else if (state.modal.kind === "prompt") {
        set((previous) => {
          const modal = previous.modal;
          if (modal === null || modal.kind !== "prompt") return previous;
          return {
            ...previous,
            modal: { ...modal, value: insertText(modal.value, text.replace(/\n/g, " ")) },
          };
        });
      } else if (state.modal.kind === "find") {
        set((previous) => {
          const modal = previous.modal;
          if (modal === null || modal.kind !== "find") return previous;
          const query = insertText(modal.query, text.replace(/\n/g, " "));
          return { ...previous, modal: findModal(query) };
        });
      } else if (state.modal.kind === "form") {
        set((previous) => {
          const modal = previous.modal;
          if (modal === null || modal.kind !== "form") return previous;
          const field = modal.fields[modal.index];
          if (field === undefined || (field.kind !== "text" && field.kind !== "secret")) {
            return previous;
          }
          const current = modal.values[field.key] ?? "";
          const next = insertText(createTextInput(current), text.replace(/\n/g, " "));
          return {
            ...previous,
            modal: { ...modal, values: { ...modal.values, [field.key]: next.text } },
          };
        });
      }
      return;
    }
    const imagePath = text.trim().replace(/^["']|["']$/g, "");
    if (looksLikeImagePath(text, (candidate) => existsSync(candidate))) {
      await actions.attachImage(imagePath.replace(/^file:\/\//i, ""));
      return;
    }
    set((previous) => {
      const pasted = applyPaste(previous.draft, text, previous.pastes);
      return { ...previous, draft: pasted.input, pastes: pasted.entries, slashIndex: 0 };
    });
  }

  /** Ctrl+V / Alt+V: reads the system clipboard (image or text) and feeds it to `handlePaste`. */
  async function pasteFromClipboard(): Promise<void> {
    const read = deps.readClipboardFn ?? (() => readClipboard({ env: config.env }));
    const content = await read();
    if (content === null) {
      set((previous) =>
        toast(previous, "info", "Nothing to paste: the clipboard is empty.", now()),
      );
      return;
    }
    if (content.kind === "image") {
      await actions.attachImage(content.path);
      return;
    }
    await handlePaste(content.text);
  }

  // ---------------------------------------------------------------------
  // Keys
  // ---------------------------------------------------------------------

  /**
   * Keys the open slash menu takes before the prompt does: the arrows choose, Tab completes, Enter
   * runs the highlighted command. Returns null when the key is not the menu's.
   */
  async function handleSlashKey(key: KeyStroke): Promise<"quit" | "continue" | null> {
    if (state.focus !== "composer" || openRequest(state) !== null) return null;
    if (key.ctrl === true || key.meta === true) return null;
    const matches = slashMatches(state.draft, state.slashIndex);
    const chosen = matches.find((match) => match.selected)?.command;
    if (chosen === undefined) return null;
    if (key.name === "up" || key.name === "down") {
      const step = key.name === "down" ? 1 : -1;
      const slashIndex = (state.slashIndex + step + matches.length) % matches.length;
      set((previous) => ({ ...previous, slashIndex }));
      return "continue";
    }
    const isEnter = key.name === "return" || key.name === "enter";
    if (key.name === "tab" || (isEnter && takesArgument(chosen.name))) {
      set((previous) => ({
        ...previous,
        slashIndex: 0,
        draft: setText(previous.draft, `${chosen.name} `),
      }));
      return "continue";
    }
    if (!isEnter) return null;
    set((previous) => ({ ...previous, slashIndex: 0 }));
    await runSlash(chosen.name, "");
    return quitRequested ? "quit" : "continue";
  }

  async function handleKey(key: KeyStroke): Promise<"quit" | "continue"> {
    lastKeyAt = now();
    if (state.modal === null && state.screen === "thread") {
      const handled = await handleSlashKey(key);
      if (handled !== null) return handled;
    }
    const context = keyContext(state);
    const isNewRequest = requestId !== null && now() - requestSeenAt < REQUEST_GRACE_MS;
    const command = resolveKey(key, {
      ...context,
      dockKind: isNewRequest ? null : context.dockKind,
    });
    if (state.modal !== null) {
      await handleModalCommand(command);
      return quitRequested ? "quit" : "continue";
    }

    const active = state.screen === "thread" ? undefined : screens[state.screen];
    if (active !== undefined) {
      if (command.kind === "closeScreen") {
        host.closeScreen();
        return "continue";
      }
      const isGlobal =
        command.kind === "quit" ||
        command.kind === "sections" ||
        command.kind === "toggleSidebar" ||
        command.kind === "toggleHelp";
      if (!isGlobal) {
        await active.key(command, key);
        return "continue";
      }
    }

    switch (command.kind) {
      case "quit":
        quitRequested = true;
        return "quit";
      case "toggleHelp":
        set((previous) => ({ ...previous, modal: { kind: "help", offset: 0 } }));
        return "continue";
      case "toggleSidebar":
        set((previous) => ({ ...previous, sidebarHidden: !previous.sidebarHidden }));
        return "continue";
      case "sections":
        set((previous) => ({ ...previous, modal: { kind: "switcher", index: 0 } }));
        return "continue";
      case "sessions": {
        // Like OpenCode's Ctrl+O: open the session picker for this folder (all folders if none).
        set((previous) => ({
          ...previous,
          modal: { kind: "resume", query: createTextInput(), index: 0 },
        }));
        return "continue";
      }
      case "find":
        set((previous) => ({
          ...previous,
          modal: findModal(createTextInput()),
        }));
        return "continue";
      case "closeScreen":
        host.closeScreen();
        return "continue";
      case "focus":
        set((previous) => ({
          ...previous,
          focus: nextFocus(previous.focus, command.delta),
        }));
        return "continue";
      case "palette":
        set((previous) => ({
          ...previous,
          modal: { kind: "palette", query: createTextInput(), index: 0 },
        }));
        return "continue";
      case "models":
        set((previous) => ({
          ...previous,
          modal: { kind: "models", query: createTextInput(), index: 0 },
        }));
        return "continue";
      case "newThread":
        set((previous) => ({ ...previous, modal: newThreadModal(previous, actions) }));
        return "continue";
      case "move":
        set((previous) => ({
          ...previous,
          sidebarIndex: clampIndex(
            previous.sidebarIndex + command.delta,
            sidebarThreads(previous.shell).length,
          ),
        }));
        return "continue";
      case "open": {
        const threads = sidebarThreads(state.shell);
        const thread = threads[Math.max(0, Math.min(state.sidebarIndex, threads.length - 1))];
        if (thread !== undefined) {
          await actions.openThread(thread.id);
          set((previous) => ({ ...previous, focus: "composer", screen: "thread" }));
        }
        return "continue";
      }
      case "scroll":
        scrollBy(command.delta);
        if (command.delta > 0) await actions.loadOlder();
        return "continue";
      case "scrollBottom":
        set((previous) => ({ ...previous, scrollFromBottom: 0 }));
        return "continue";
      case "interrupt":
        if (threadBusy(state) || agentsAtWork(state) > 0) await actions.interrupt();
        return "continue";
      case "cycleMode":
        await actions.cycleMode();
        return "continue";
      case "expand": {
        const { visibleFolds } = layout(screenSize);
        const target =
          visibleFolds.filter((fold) => fold.kind === "group").at(-1) ?? visibleFolds.at(-1);
        if (target !== undefined) toggleFold(target);
        return "continue";
      }
      case "expandAll":
        toggleAllFolds();
        return "continue";
      case "dock":
        await handleDock(command.action);
        return "continue";
      case "edit":
        set((previous) => ({
          ...previous,
          draft: applyEdit(previous.draft, command.op),
          slashIndex: 0,
        }));
        return "continue";
      case "insert":
        if (actions.questions.goOnFromNumbers(command.text)) return "continue";
        set((previous) => ({
          ...previous,
          draft: insertText(previous.draft, command.text),
          slashIndex: 0,
        }));
        return "continue";
      case "pasteClipboard":
        await pasteFromClipboard();
        return "continue";
      case "send": {
        const parsed = /^\s*\/([a-z-]+)(?:\s+([\s\S]*))?$/i.exec(state.draft.text);
        if (parsed !== null) {
          const name = `/${(parsed[1] ?? "").toLowerCase()}`;
          const handled = await runSlash(name, (parsed[2] ?? "").trim());
          if (handled) return quitRequested ? "quit" : "continue";
        }
        await actions.send(command.delivery);
        return "continue";
      }
      default:
        return "continue";
    }
  }

  function stop(): void {
    quitRequested = true;
    unsubscribeConnection();
    resolveQuit?.();
  }

  // ---------------------------------------------------------------------
  // The loop
  // ---------------------------------------------------------------------

  async function run(): Promise<void> {
    const stdin = deps.stdin ?? process.stdin;
    const stdout = deps.stdout ?? process.stdout;
    let painting = false;
    let previousCursor = "";

    const paint = (): void => {
      if (suspended || painting) return;
      painting = true;
      try {
        const result = layout({ width: stdout.columns ?? 100, height: stdout.rows ?? 32 });
        const changes = diffFrames(previousFrame, result.frame);
        previousFrame = result.frame;
        const cursor =
          result.cursor === null
            ? CURSOR_HIDE
            : `${moveCursor(result.cursor.row, result.cursor.col)}${CURSOR_SHOW}`;
        if (changes === "" && cursor === previousCursor) return;
        previousCursor = cursor;
        stdout.write(
          changes === "" ? cursor : `${SYNC_BEGIN}${CURSOR_HIDE}${changes}${cursor}${SYNC_END}`,
        );
      } finally {
        painting = false;
      }
    };
    paintSoon = paint;

    let scheduled = false;
    const schedule = (): void => {
      if (scheduled) return;
      scheduled = true;
      setImmediate(() => {
        scheduled = false;
        paint();
      });
    };
    listeners.add(schedule);

    try {
      await client.connect();
    } catch {
      set((previous) => ({ ...previous, connection: client.state }));
    }
    if (client.state === "open") await startStreams();
    previousFrame = null;
    // Whatever ends the process, the owner gets their own screen and cursor back.
    const restoreScreen = (): void => {
      stdout.write(leaveAltScreen());
    };
    process.once("exit", restoreScreen);
    stdout.write(enterAltScreen() + (mouse ? MOUSE_ON : ""));
    paint();

    let secondsShown = 0;
    const tick = (): void => {
      if (suspended) return;
      if (state.toast !== null && activeToast(state, now()) === null) {
        set((previous) => ({ ...previous, toast: null }));
      }
      const working = threadBusy(state) || isStreaming(state);
      const atHome = state.thread === null && state.screen === "thread" && state.modal === null;
      const lively = working || (atHome && now() - lastKeyAt < HOME_MOTION_MS);
      if (theme.motion && lively) {
        set((previous) => ({ ...previous, frame: previous.frame + 1 }));
        return;
      }
      // Without motion the elapsed and waiting clocks still have to advance.
      const seconds = Math.floor(now() / 1_000);
      if (working && seconds !== secondsShown) {
        secondsShown = seconds;
        schedule();
      }
    };
    const spinner = setInterval(tick, FRAME_MS);
    spinner.unref?.();

    /** Finishes what a key, a click or a paste asked for. A request the server refuses is shown. */
    const perform = async (work: Promise<unknown>): Promise<void> => {
      let result: unknown;
      try {
        result = await work;
      } catch (error) {
        host.toast("danger", error instanceof Error ? error.message : String(error));
      }
      if (result === "quit") resolveQuit?.();
      else paint();
    };

    // Keys are read from a second stream, so mouse reports never reach the key parser.
    const keys = new PassThrough();
    const withoutMouse = createMouseFilter((input) => {
      void perform(handleMouse(input));
    });
    const onData = (chunk: Buffer | string): void => {
      if (suspended) return;
      const text = withoutMouse(chunk);
      if (text !== "") keys.write(text);
    };
    emitKeypressEvents(keys);
    if (stdin.isTTY && stdin.setRawMode) stdin.setRawMode(true);
    stdin.resume();

    // Bracketed paste: the terminal wraps pasted text in ESC[200~ … ESC[201~, which readline reports
    // as `paste-start`, one keypress per character, then `paste-end`. Buffer those characters and
    // hand the whole paste to `handlePaste` so long text folds into a chip instead of being typed.
    let pasteBuffer: string | null = null;
    const onKeypress = (_text: string | undefined, key: Key): void => {
      if (suspended) return;
      if (key.name === "paste-start") {
        pasteBuffer = "";
        return;
      }
      if (key.name === "paste-end") {
        const buffered = pasteBuffer ?? "";
        pasteBuffer = null;
        void perform(handlePaste(buffered));
        return;
      }
      if (pasteBuffer !== null) {
        pasteBuffer += key.sequence ?? _text ?? "";
        return;
      }
      void perform(handleKey(key));
    };
    const onResize = (): void => {
      previousFrame = null;
      paint();
    };

    keys.on("keypress", onKeypress);
    stdin.on("data", onData);
    stdout.on("resize", onResize);

    await new Promise<void>((resolve) => {
      resolveQuit = resolve;
    });

    stdin.off("data", onData);
    keys.destroy();
    stdout.off("resize", onResize);
    clearInterval(spinner);
    listeners.delete(schedule);
    if (stdin.isTTY && stdin.setRawMode) stdin.setRawMode(false);
    stdin.pause();
    process.off("exit", restoreScreen);
    restoreScreen();
    unsubscribeConnection();
    actions.close();
    client.close();
  }

  return {
    actions,
    state: () => state,
    render: renderWith,
    handleKey,
    handleMouse,
    handlePaste,
    run,
    stop,
  };
}

function clampIndex(value: number, count: number): number {
  if (count <= 0) return 0;
  return Math.max(0, Math.min(count - 1, value));
}

/** The key context for the workbench loop. */
export function keyContextFor(state: AppState) {
  return keyContext(state);
}

/** Renders without a terminal, for tests. */
export function renderOnce(deps: WorkbenchDeps, screen: { width: number; height: number }): Frame {
  return createWorkbench(deps).render(screen);
}

export type { FormFieldSpec };
