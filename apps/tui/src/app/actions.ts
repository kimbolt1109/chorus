import {
  PERMISSION_MODE_ORDER,
  runAtWork,
  type Attachment,
  type ModelSelection,
  type PermissionMode,
  type Project,
  type ProviderEntry,
  type RequestDecision,
  type RequestState,
  type Run,
  type ShellEvent,
  type ShellSnapshot,
  type Thread,
  type ThreadEvent,
  type ThreadSnapshot,
  type TurnItem,
} from "@chorus/core";

import type { UrielClient } from "@/client/urielClient.js";
import { attachTui } from "@/terminalAttach.js";
import { deriveConnectorList } from "@/ui/projections.js";
import { keptWorktreeNotice } from "./deleteThread.js";
import type { KeyStroke } from "./keymap.js";
import {
  chooseDefaultProvider,
  choosePermissionMode,
  findProjectForDirectory,
  firstModelFor,
  mostRecentThread,
  resolveThreadRef,
  type LaunchMode,
} from "./launch.js";
import { countImages, createPromptDraft, type OutgoingMessage } from "./promptDraft.js";
import { createQuestions, type Questions } from "./questions.js";
import {
  agentsAtWork,
  createAppState,
  openRequest,
  selectedThread,
  sidebarThreads,
  toast,
  withOutput,
  withShell,
  withShellEvent,
  withThreadEvent,
  withThreadSnapshot,
  type AppState,
  type DiffScope,
} from "./state.js";

export interface ActionDeps {
  readonly client: UrielClient;
  readonly getState: () => AppState;
  readonly setState: (updater: (previous: AppState) => AppState) => void;
  readonly attachFn?: typeof attachTui;
  /** The environment an attached tool gets, without this app's session token. */
  readonly env: NodeJS.ProcessEnv;
  readonly now?: () => number;
  readonly uploadFn?: (client: UrielClient, path: string) => Promise<Attachment>;
  /** The directory `uriel` was run from; undefined keeps the old "open the first thread" start. */
  readonly launchCwd?: string;
  readonly launchMode?: LaunchMode;
  readonly launchThreadId?: string;
}

/** What the workbench should do after `start()` settles. */
export interface StartOutcome {
  /** True when `--resume` was given without a thread id, so the picker should open. */
  readonly openResumePicker: boolean;
}

export interface Defaults {
  profileId: string | null;
  mode: PermissionMode;
}

export interface NewThread {
  readonly projectId: string | null;
  readonly profileId: string;
  readonly model: ModelSelection;
  readonly mode: PermissionMode;
  readonly worktree: boolean;
  readonly light?: boolean;
}

type Delivery = "queue" | "steer" | "interrupt";

/** The controller the keymap and the loop call: every network effect lives here. */
export interface Actions {
  start(): Promise<StartOutcome>;
  close(): void;
  openThread(threadId: string): Promise<void>;
  refreshShell(): Promise<void>;
  send(delivery: Delivery): Promise<void>;
  /** Stops the turn at work, or the agents that go on when there is none. */
  interrupt(): Promise<void>;
  /** Answers a request once. False when this decision was not taken; a refusal is shown. */
  decide(request: RequestState, decision: RequestDecision): Promise<boolean>;
  readonly questions: Questions;
  /** Makes a thread and opens it. What stands in the prompt is sent to it as its first message. */
  createThread(options: NewThread): Promise<Thread | null>;
  forkThread(): Promise<void>;
  setMode(mode: PermissionMode): Promise<void>;
  cycleMode(): Promise<void>;
  setModel(profileId: string, model: ModelSelection): Promise<void>;
  loadDiff(scope: DiffScope): Promise<void>;
  loadOlder(): Promise<void>;
  /** Puts the files back to how they were before this turn. */
  revertTurn(run: Run): Promise<void>;
  /** Changes the open thread. False when nothing changed; a refusal is shown as a toast. */
  updateThread(patch: Record<string, unknown>): Promise<boolean>;
  /**
   * Deletes the open thread and leaves it, and names a worktree that had to stay. False when the
   * thread is still there, with the reason shown.
   */
  deleteThread(): Promise<boolean>;
  attachProvider(): Promise<void>;
  uploadAttachment(path: string): Promise<Attachment | null>;
  attachImage(path: string): Promise<Attachment | null>;
  clearDraft(): void;
  toast(kind: "info" | "success" | "danger", text: string): void;
  defaults(): Defaults;
}

function isCommandRunning(item: TurnItem): boolean {
  return item.type === "command" && (item.status === "running" || item.status === "pending");
}

/** What grows while it runs: the server saves only some of its snapshots and streams the rest. */
function hasLiveOutput(item: TurnItem): boolean {
  if (item.status !== "running") return false;
  // The server opens a command's stream when it runs: a subscription before that ends at once.
  if (item.type === "command") return true;
  return (item.type === "reasoning" || item.type === "assistant_message") && item.streaming;
}

/** Uploads a local file through the client; separated so tests can inject a fake. */
async function defaultUpload(client: UrielClient, path: string): Promise<Attachment> {
  return client.uploadAttachment(path);
}

/** Appends a chip token such as `[Image #1]` at the end of the draft with a separating space. */
export function appendDraftToken(draft: AppState["draft"], token: string): AppState["draft"] {
  const needsSpace = draft.text !== "" && !/\s$/.test(draft.text);
  const text = `${draft.text}${needsSpace ? " " : ""}${token}`;
  return { ...draft, text, cursor: text.length, historyIndex: null };
}

/**
 * The mode after the current one, over the modes this provider supports. A mode it does not support
 * leads to the first it does, also when that is the only one.
 */
export function nextPermissionMode(
  current: PermissionMode,
  supported: readonly PermissionMode[] | undefined,
): PermissionMode {
  const modes = (supported ?? PERMISSION_MODE_ORDER).filter((mode) =>
    PERMISSION_MODE_ORDER.includes(mode),
  );
  const index = modes.indexOf(current);
  return modes[(index + 1) % modes.length] ?? current;
}

/** Prepends a page of older runs and items, keeping each list ordered. */
export function mergeOlder(
  current: ThreadSnapshot,
  page: { runs: ThreadSnapshot["runs"]; items: ThreadSnapshot["items"]; hasOlder: boolean },
): ThreadSnapshot {
  const runIds = new Set(current.runs.map((run) => run.id));
  const itemIds = new Set(current.items.map((entry) => `${entry.runId}:${entry.item.id}`));
  const runs = [...page.runs.filter((run) => !runIds.has(run.id)), ...current.runs].sort(
    (a, b) => a.ordinal - b.ordinal,
  );
  const items = [
    ...page.items.filter((entry) => !itemIds.has(`${entry.runId}:${entry.item.id}`)),
    ...current.items,
  ];
  return { ...current, runs, items, hasOlder: page.hasOlder };
}

export function createActions(deps: ActionDeps): Actions {
  const { client } = deps;
  const now = deps.now ?? Date.now;
  let threadUnsub: (() => void) | null = null;
  let shellUnsub: (() => void) | null = null;
  const outputUnsubs = new Map<string, () => void>();
  let currentThreadId: string | null = null;
  /** Counts the threads opened, so an answer that comes after a switch is known to be late. */
  let openings = 0;
  /** Counts the times a thread was chosen to be shown, also when it was on the screen already. */
  let choices = 0;
  /** The thread being made, so a message sent meanwhile goes to it and does not make another. */
  let making: { readonly thread: Promise<Thread | null>; readonly choice: number } | null = null;
  let preferences: { defaultProfileId: string | null; defaultMode: PermissionMode } = {
    defaultProfileId: null,
    defaultMode: "ask",
  };

  const get = deps.getState;
  const set = deps.setState;
  const prompt = createPromptDraft(get, set);
  const questions = createQuestions({ get, set, prompt, decide, notify });
  /** Requests whose decision is on its way or was taken: a second key must not decide again. */
  const decided = new Set<string>();

  function notify(kind: "info" | "success" | "danger", text: string): void {
    set((previous) => toast(previous, kind, text, now()));
  }

  function activeProject(): Project | null {
    const state = get();
    const id = state.launchProjectId;
    if (id === null) return null;
    return state.shell.projects.find((project) => project.id === id) ?? null;
  }

  function defaults(): Defaults {
    const state = get();
    const project = activeProject();
    const profile = chooseDefaultProvider(
      state.shell.providers,
      preferences.defaultProfileId,
      project,
    );
    const mode = choosePermissionMode(
      profile?.capabilities.permissionModes,
      project,
      preferences.defaultMode,
    );
    return {
      profileId: profile?.profile.id ?? null,
      mode,
    };
  }

  function dropOutputSubscriptions(): void {
    for (const unsub of outputUnsubs.values()) unsub();
    outputUnsubs.clear();
  }

  /** Keeps one live-output subscription per running command card, thought and reply. */
  function syncOutputSubscriptions(snapshot: ThreadSnapshot | null): void {
    const running = new Set(
      (snapshot?.items ?? [])
        .filter((entry) => hasLiveOutput(entry.item))
        .map((entry) => entry.item.id),
    );
    for (const [itemId, unsub] of outputUnsubs) {
      if (!running.has(itemId)) {
        unsub();
        outputUnsubs.delete(itemId);
      }
    }
    if (snapshot === null) return;
    for (const itemId of running) {
      if (outputUnsubs.has(itemId)) continue;
      const unsub = client.subscribe(
        { kind: "output", threadId: snapshot.thread.id, itemId },
        {
          onSnapshot: () => {},
          onEvent: () => {},
          onOutput: (mode, text) => {
            set((previous) => withOutput(previous, itemId, text, mode));
          },
        },
      );
      outputUnsubs.set(itemId, unsub);
    }
  }

  function watchThread(threadId: string): void {
    threadUnsub?.();
    currentThreadId = threadId;
    set((previous) => ({ ...previous, openingThreadId: threadId }));
    threadUnsub = client.subscribe<ThreadSnapshot, ThreadEvent>(
      { kind: "thread", threadId },
      {
        onSnapshot: (snapshot) => {
          set((previous) => withThreadSnapshot(previous, snapshot));
          // The snapshot emptied the live output: only a new subscription sends it whole again.
          dropOutputSubscriptions();
          syncOutputSubscriptions(snapshot);
        },
        onEvent: (event) => {
          set((previous) => withThreadEvent(previous, event));
          if (event.type === "thread.removed" && event.threadId === threadId) leaveThread(threadId);
          syncOutputSubscriptions(get().thread);
        },
        onEnd: (reason, message) => {
          if (reason === "removed" || get().thread === null) leaveThread(threadId);
          if (reason !== "removed") notify("danger", `Thread stream ended: ${message ?? reason}`);
        },
      },
    );
  }

  /** Goes back to the empty prompt when this thread is the open one, so nothing more is sent to it. */
  function leaveThread(threadId: string): void {
    if (currentThreadId !== threadId) return;
    threadUnsub?.();
    threadUnsub = null;
    currentThreadId = null;
    dropOutputSubscriptions();
    set((previous) => ({ ...previous, thread: null, openingThreadId: null }));
  }

  async function openThread(threadId: string): Promise<void> {
    choices += 1;
    if (currentThreadId === threadId && get().thread !== null) return;
    openings += 1;
    set((previous) => ({
      ...previous,
      thread: null,
      loadingOlder: false,
      liveOutput: {},
      scrollFromBottom: 0,
    }));
    watchThread(threadId);
  }

  async function refreshShell(): Promise<void> {
    try {
      const prefs = await client.request("preferences.get", {});
      preferences = {
        defaultProfileId: prefs.defaultProfileId,
        defaultMode: prefs.defaultMode,
      };
      set((previous) => ({ ...previous, preferredProfileId: prefs.defaultProfileId }));
    } catch {
      // The shell stream delivers the same state; a failure here is not fatal.
    }
  }

  /** The project id registered for a directory, registering it once if the folder exists. */
  async function resolveLaunchProject(cwd: string): Promise<string | null> {
    const existing = findProjectForDirectory(get().shell.projects, cwd);
    if (existing !== null) return existing.id;
    try {
      const project = await client.request("projects.add", { path: cwd });
      set((previous) => ({
        ...previous,
        launchProjectId: project.id,
        launchCwd: cwd,
        shell: {
          ...previous.shell,
          projects: previous.shell.projects.some((item) => item.id === project.id)
            ? previous.shell.projects
            : [...previous.shell.projects, project],
        },
      }));
      return project.id;
    } catch (error) {
      notify(
        "danger",
        `Could not open this folder as a project: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
  }

  /** Waits for the first shell snapshot (providers are seeded on boot), or a short timeout. */
  async function waitForShell(timeoutMs = 2_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const shell = get().shell;
      if (shell.providers.length > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }

  async function start(): Promise<StartOutcome> {
    shellUnsub?.();
    shellUnsub = client.subscribe<ShellSnapshot, ShellEvent>(
      { kind: "shell" },
      {
        onSnapshot: (snapshot) => {
          set((previous) => withShell(previous, snapshot));
        },
        onEvent: (event) => {
          set((previous) => withShellEvent(previous, event));
        },
      },
    );
    await refreshShell();
    await waitForShell();

    const cwd = deps.launchCwd;
    if (cwd === undefined) {
      // No folder given (an old caller): keep the behaviour of opening the newest thread.
      const first = sidebarThreads(get().shell)[0];
      if (first !== undefined && get().thread === null) await openThread(first.id);
      return { openResumePicker: false };
    }

    const projectId = await resolveLaunchProject(cwd);
    set((previous) => ({ ...previous, launchProjectId: projectId, launchCwd: cwd }));

    const mode: LaunchMode = deps.launchMode ?? "new";
    const threads = get().shell.threads.filter(
      (thread) => !thread.archived && (projectId === null || thread.projectId === projectId),
    );

    if (mode === "continue") {
      const latest = mostRecentThread(threads, projectId);
      if (latest !== null) {
        await openThread(latest.id);
      } else {
        notify("info", `No thread in ${cwd} yet. Send a message to start one.`);
      }
      return { openResumePicker: false };
    }

    if (mode === "resume") {
      if (deps.launchThreadId === undefined) return { openResumePicker: true };
      const all = get().shell.threads;
      const match = resolveThreadRef(all, deps.launchThreadId);
      if (match === null) {
        notify("danger", `No thread matches "${deps.launchThreadId}" in this folder.`);
        return { openResumePicker: true };
      }
      if (projectId !== null && match.projectId !== projectId) {
        const elsewhere =
          match.projectId === null
            ? "a scratch thread"
            : (get().shell.projects.find((project) => project.id === match.projectId)?.name ??
              "another project");
        notify("info", `That thread belongs to ${elsewhere}, not this folder.`);
        return { openResumePicker: true };
      }
      await openThread(match.id);
      return { openResumePicker: false };
    }

    // "new": leave the conversation empty; the first message opens a thread in this project.
    return { openResumePicker: false };
  }

  function close(): void {
    shellUnsub?.();
    shellUnsub = null;
    threadUnsub?.();
    threadUnsub = null;
    dropOutputSubscriptions();
  }

  /** Asks the server to probe a profile whose status is unknown, then waits for the shell to update. */
  async function probeProfile(profileId: string): Promise<ProviderEntry | null> {
    try {
      const entry = await client.request("providers.probe", { profileId });
      set((previous) => withShellEvent(previous, { type: "provider.upserted", entry }));
      return entry;
    } catch {
      return null;
    }
  }

  /** True when a profile is enabled, installed and signed in (unknown counts as possibly usable). */
  function looksUsable(entry: ProviderEntry): boolean {
    if (!entry.profile.enabled) return false;
    if (entry.status === null) return true;
    return entry.status.installed && entry.status.signedIn !== "no";
  }

  /**
   * The provider and model a new thread should start with, probing an unknown status once. Returns
   * null only when no enabled provider can offer a model at all.
   */
  async function resolveStarter(): Promise<{
    profileId: string;
    model: ModelSelection;
    mode: PermissionMode;
  } | null> {
    const base = defaults();
    const project = activeProject();
    const order = [...get().shell.providers]
      .filter(looksUsable)
      .sort(
        (a, b) => Number(b.profile.id === base.profileId) - Number(a.profile.id === base.profileId),
      );

    for (const entry of order) {
      let current: ProviderEntry | undefined = entry;
      if (current.status === null) {
        const probed = await probeProfile(entry.profile.id);
        if (probed !== null) current = probed;
      }
      const model = firstModelFor(current, project);
      if (model !== null) {
        return {
          profileId: entry.profile.id,
          model,
          mode: choosePermissionMode(current?.capabilities.permissionModes, project, base.mode),
        };
      }
    }
    return null;
  }

  /** The thread for the first message, on the provider and model that are chosen by default. */
  async function makeDefaultThread(choice: number): Promise<Thread | null> {
    const starter = await resolveStarter();
    if (starter === null) {
      notify(
        "danger",
        "No enabled provider offers a model. Sign a tool in through its CLI, or use /model once one reports models.",
      );
      return null;
    }
    const options = { ...starter, projectId: get().launchProjectId, worktree: false };
    return requestThread(options, choice);
  }

  /** Every message waits for the same promise, so they go out in the order they were sent. */
  function track(make: (choice: number) => Promise<Thread | null>): Promise<Thread | null> {
    notify("info", "Starting a thread…");
    const choice = choices;
    const thread = make(choice).finally(() => {
      if (making?.thread === thread) making = null;
    });
    making = { thread, choice };
    return thread;
  }

  /** Where a message sent now belongs: the thread that comes next, the open one, or a new one. */
  async function targetThread(): Promise<string | null> {
    const isNext = making?.choice === choices;
    if (currentThreadId !== null && !isNext) return currentThreadId;
    if (making !== null) notify("info", "Starting a thread…");
    const thread = await (making?.thread ?? track(makeDefaultThread));
    return thread?.id ?? null;
  }

  /** Sends a message under its id. It is back in the prompt when there is no thread or no answer. */
  async function deliver(
    message: OutgoingMessage,
    threadId: string | null,
    delivery: Delivery,
  ): Promise<void> {
    if (threadId === null) {
      message.putBack();
      return;
    }
    try {
      await client.request("threads.send", {
        threadId,
        text: message.text,
        attachments: message.attachments,
        delivery,
        clientMessageId: message.id,
      });
      set((previous) => ({ ...previous, scrollFromBottom: 0 }));
    } catch (error) {
      notify("danger", error instanceof Error ? error.message : String(error));
      message.putBack();
    }
  }

  async function send(delivery: Delivery): Promise<void> {
    const message = prompt.take();
    if (message !== null) await deliver(message, await targetThread(), delivery);
  }

  async function interrupt(): Promise<void> {
    const shown = get().thread;
    if (shown === null) return;
    const threadId = shown.thread.id;
    const runId = runAtWork(shown.runs)?.id;
    const agents = runId === undefined ? agentsAtWork(get()) : 0;
    try {
      await client.request("threads.interrupt", { threadId, runId });
      const agent = agents === 1 ? "agent that was" : `${agents} agents`;
      notify("info", agents === 0 ? "Stopped the running turn." : `Stopped the ${agent} at work.`);
    } catch (error) {
      notify("danger", error instanceof Error ? error.message : String(error));
    }
  }

  async function decide(request: RequestState, decision: RequestDecision): Promise<boolean> {
    const requestId = request.request.id;
    if (decided.has(requestId)) return false;
    decided.add(requestId);
    try {
      await client.request("threads.respond", { threadId: request.threadId, requestId, decision });
      return true;
    } catch (error) {
      decided.delete(requestId);
      notify("danger", error instanceof Error ? error.message : String(error));
      return false;
    }
  }

  /** Opens a thread the owner asked for, unless they have chosen another since `choice`. */
  async function arrive(
    thread: Thread,
    choice: number,
    { made, opened = made }: { readonly made: string; readonly opened?: string },
  ): Promise<void> {
    if (choice !== choices) {
      notify("success", `${made} Ctrl+O lists the threads.`);
      return;
    }
    set((previous) => ({ ...previous, sidebarIndex: 0 }));
    await openThread(thread.id);
    notify("success", opened);
  }

  /** Makes a thread and opens it. Null when the server refuses, which is shown. */
  async function requestThread(options: NewThread, choice: number): Promise<Thread | null> {
    let thread: Thread;
    try {
      thread = await client.request("threads.create", {
        projectId: options.projectId,
        profileId: options.profileId,
        model: options.model,
        mode: options.mode,
        worktree: options.projectId === null || !options.worktree ? null : {},
        ...(options.light === true ? { light: true } : {}),
      });
    } catch (error) {
      notify("danger", error instanceof Error ? error.message : String(error));
      return null;
    }
    const name = thread.title || "a new thread";
    await arrive(thread, choice, { made: `Started ${name}.`, opened: `Opened ${name}.` });
    return thread;
  }

  /**
   * The message goes on its own, as only `threads.send` takes its id: along with a thread whose
   * answer is lost, it would be back in the prompt while the server already runs it.
   */
  async function createThread(options: NewThread): Promise<Thread | null> {
    const message = prompt.take();
    const thread = await track((choice) => requestThread(options, choice));
    if (message !== null) await deliver(message, thread?.id ?? null, "queue");
    return thread;
  }

  async function forkThread(): Promise<void> {
    const threadId = get().thread?.thread.id;
    if (threadId === undefined) return;
    await track(async (choice) => {
      try {
        const thread = await client.request("threads.fork", { threadId });
        await arrive(thread, choice, { made: `Forked into ${thread.title || "a new thread"}.` });
        return thread;
      } catch (error) {
        notify("danger", error instanceof Error ? error.message : String(error));
        return null;
      }
    });
  }

  async function setMode(mode: PermissionMode): Promise<void> {
    const threadId = get().thread?.thread.id;
    if (threadId === undefined) return;
    try {
      await client.request("threads.update", { threadId, patch: { mode } });
      notify("info", `Mode: ${mode}`);
    } catch (error) {
      notify("danger", error instanceof Error ? error.message : String(error));
    }
  }

  async function cycleMode(): Promise<void> {
    const thread = get().thread?.thread;
    if (thread === undefined) return;
    const provider = get().shell.providers.find((entry) => entry.profile.id === thread.profileId);
    await setMode(nextPermissionMode(thread.mode, provider?.capabilities.permissionModes));
  }

  async function setModel(profileId: string, model: ModelSelection): Promise<void> {
    const threadId = get().thread?.thread.id;
    if (threadId === undefined) return;
    try {
      await client.request("threads.update", { threadId, patch: { profileId, model } });
      notify(
        "success",
        `Model: ${model.model}${model.effort === undefined ? "" : ` (${model.effort})`}`,
      );
    } catch (error) {
      notify("danger", error instanceof Error ? error.message : String(error));
    }
  }

  async function loadDiff(scope: DiffScope): Promise<void> {
    const threadId = get().thread?.thread.id;
    if (threadId === undefined) return;
    set((previous) => ({
      ...previous,
      modal: {
        kind: "diff",
        title: "Changes",
        scope,
        rows: [],
        offset: 0,
        loading: true,
      },
    }));
    try {
      const diff = (await client.request("git.diff", { threadId, scope })) as {
        baseRef: string | null;
        files: {
          path: string;
          kind: string;
          additions: number;
          deletions: number;
          patch: string;
          binary: boolean;
        }[];
      };
      const rows: string[] = [];
      if (diff.files.length === 0) {
        rows.push("No changes in this scope.");
      }
      for (const file of diff.files) {
        rows.push(`${file.kind} ${file.path}  +${file.additions} -${file.deletions}`);
        if (file.binary) rows.push("  (binary)");
        else rows.push(...file.patch.split("\n"));
      }
      set((previous) => ({
        ...previous,
        modal:
          previous.modal?.kind === "diff"
            ? { ...previous.modal, rows, loading: false }
            : previous.modal,
      }));
    } catch (error) {
      set((previous) => ({
        ...previous,
        modal: {
          kind: "notice",
          title: "Changes",
          rows: [error instanceof Error ? error.message : String(error)],
        },
      }));
    }
  }

  async function loadOlder(): Promise<void> {
    const snapshot = get().thread;
    if (snapshot === null || !snapshot.hasOlder || get().loadingOlder) return;
    const first = [...snapshot.runs].sort((a, b) => a.ordinal - b.ordinal)[0];
    if (first === undefined) return;
    const opening = openings;
    set((previous) => ({ ...previous, loadingOlder: true }));
    try {
      const page = (await client.request("threads.history", {
        threadId: snapshot.thread.id,
        beforeOrdinal: first.ordinal,
        maxRuns: 10,
      })) as { runs: ThreadSnapshot["runs"]; items: ThreadSnapshot["items"]; hasOlder: boolean };
      if (opening !== openings) return;
      set((previous) => ({
        ...previous,
        thread: previous.thread === null ? null : mergeOlder(previous.thread, page),
        loadingOlder: false,
      }));
    } catch (error) {
      if (opening !== openings) return;
      set((previous) => ({ ...previous, loadingOlder: false }));
      notify("danger", error instanceof Error ? error.message : String(error));
    }
  }

  async function revertTurn(run: Run): Promise<void> {
    try {
      await client.request("threads.revert", { threadId: run.threadId, runId: run.id });
      notify("success", `Reverted turn ${run.ordinal}.`);
    } catch (error) {
      notify("danger", error instanceof Error ? error.message : String(error));
    }
  }

  async function updateThread(patch: Record<string, unknown>): Promise<boolean> {
    const threadId = get().thread?.thread.id;
    if (threadId === undefined) return false;
    try {
      await client.request("threads.update", { threadId, patch });
      return true;
    } catch (error) {
      notify("danger", error instanceof Error ? error.message : String(error));
      return false;
    }
  }

  async function deleteThread(): Promise<boolean> {
    const threadId = get().thread?.thread.id;
    if (threadId === undefined) return false;
    try {
      const { keptWorktree } = await client.request("threads.delete", { threadId });
      leaveThread(threadId);
      set((previous) => ({
        ...previous,
        ...(keptWorktree === undefined ? {} : { modal: keptWorktreeNotice(keptWorktree) }),
      }));
      return true;
    } catch (error) {
      notify("danger", error instanceof Error ? error.message : String(error));
      return false;
    }
  }

  async function attachProvider(): Promise<void> {
    const thread = get().thread?.thread;
    if (thread === undefined) return;
    const connectors = deriveConnectorList(get().shell.providers);
    const entry = get().shell.providers.find((item) => item.profile.id === thread.profileId);
    const match =
      connectors.find((connector) => connector.id === entry?.profile.kind) ??
      connectors.find((connector) => connector.command !== null);
    if (match?.command === null || match === undefined) {
      notify("danger", "No provider executable is configured to attach.");
      return;
    }
    const attach = deps.attachFn ?? attachTui;
    try {
      await attach(match.command, [], { env: deps.env });
    } catch (error) {
      notify("danger", error instanceof Error ? error.message : String(error));
    }
  }

  async function uploadAttachment(
    path: string,
    options: { quiet?: boolean } = {},
  ): Promise<Attachment | null> {
    try {
      const upload = deps.uploadFn ?? defaultUpload;
      const attachment = await upload(client, path);
      const label =
        attachment.kind === "image" ? `[Image #${countImages(get().attachments) + 1}]` : null;
      set((previous) => ({
        ...previous,
        attachments: [...previous.attachments, attachment],
        ...(label === null ? {} : { draft: appendDraftToken(previous.draft, label) }),
      }));
      if (options.quiet !== true) notify("success", `Attached ${attachment.name}.`);
      return attachment;
    } catch (error) {
      notify("danger", error instanceof Error ? error.message : String(error));
      return null;
    }
  }

  /** Uploads a file dropped in by a paste or clipboard read without the toast, for image chips. */
  async function attachImage(path: string): Promise<Attachment | null> {
    const attachment = await uploadAttachment(path, { quiet: true });
    if (attachment !== null) notify("success", `Attached ${attachment.name}.`);
    return attachment;
  }

  function clearDraft(): void {
    set((previous) => ({
      ...previous,
      draft: { ...previous.draft, text: "", cursor: 0 },
      attachments: [],
      pastes: [],
    }));
  }

  return {
    start,
    close,
    openThread,
    refreshShell,
    send,
    interrupt,
    decide,
    questions,
    createThread,
    forkThread,
    setMode,
    cycleMode,
    setModel,
    loadDiff,
    loadOlder,
    revertTurn,
    updateThread,
    deleteThread,
    attachProvider,
    uploadAttachment,
    attachImage,
    clearDraft,
    toast: notify,
    defaults,
  };
}

/** Builds the controller state a fresh workbench starts from. */
export function initialState(serverUrl: string): AppState {
  return createAppState({ serverUrl });
}

/** The thread the sidebar currently points at, or null. */
export function highlightedThread(state: AppState): Thread | null {
  return selectedThread(state);
}

/** Exported so the loop can answer "is the caret in a command card" style questions in tests. */
export function runningCommands(state: AppState): TurnItem[] {
  return (state.thread?.items ?? [])
    .filter((entry) => isCommandRunning(entry.item))
    .map((entry) => entry.item);
}

/** The key context the loop builds for `resolveKey`. */
export function keyContext(state: AppState): {
  modal: AppState["modal"];
  dockKind: "approval" | "question" | null;
  focus: AppState["focus"];
  screen: boolean;
  busy: boolean;
  draftEmpty: boolean;
  typing: boolean;
  isDraftMessage: boolean;
  takesOnlyChoices: boolean;
  questionParts: number;
} {
  const request = openRequest(state);
  const parts = request?.request.kind === "question" ? request.request.questions : [];
  const draft = state.draft.text.trim();
  return {
    modal: state.modal,
    dockKind:
      request === null ? null : request.request.kind === "approval" ? "approval" : "question",
    focus: state.focus,
    screen: state.screen !== "thread",
    busy: state.thread?.thread.status === "running" || state.thread?.thread.status === "starting",
    draftEmpty: draft === "",
    typing: state.focus === "composer" && draft !== "",
    isDraftMessage: state.isDraftMessage,
    takesOnlyChoices: parts[state.questionIndex]?.allowFreeText === false,
    questionParts: parts.length,
  };
}

/** Re-exported for the loop's key handling. */
export type { KeyStroke };
