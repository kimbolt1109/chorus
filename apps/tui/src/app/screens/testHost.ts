import type { AppState, FormFieldSpec, Modal, ScreenId, Toast } from "@/app/state.js";
import { createAppState } from "@/app/state.js";
import type { UrielClient } from "@/client/urielClient.js";
import { createTheme } from "@/ui/theme.js";
import type { ScreenHost } from "./types.js";

export interface FakeHost {
  readonly host: ScreenHost;
  readonly calls: Array<{ method: string; params: unknown }>;
  readonly toasts: Array<{ kind: Toast["kind"]; text: string }>;
  readonly prompts: Array<{ title: string; label: string; command: string; initial: string }>;
  readonly forms: Array<{ title: string; fields: readonly FormFieldSpec[]; command: string }>;
  readonly modals: Modal[];
  readonly openedThreads: string[];
  readonly openedUrls: string[];
  readonly keptEdits: Array<{ title: string; text: string }>;
  /** Moves a second on each time a screen looks at it, as if the owner had read what is shown. */
  readonly clock: { now: number; step: number };
  state(): AppState;
  patch(partial: Partial<AppState>): void;
  closeScreen(): void;
}

/**
 * A ScreenHost backed by a scripted client: every `request` is answered by `answers`, unknown
 * methods reject so a missing stub is loud rather than silent.
 */
export function fakeHost(options: {
  readonly answers: Record<string, (params: unknown) => unknown>;
  readonly state?: Partial<AppState>;
  /** The snapshot each topic kind sends as soon as it is subscribed to. */
  readonly snapshots?: Readonly<Record<string, unknown>>;
}): FakeHost {
  const theme = createTheme({ noColor: true });
  let state: AppState = {
    ...createAppState({ serverUrl: "http://127.0.0.1:4317" }),
    ...options.state,
  };
  const calls: FakeHost["calls"] = [];
  const toasts: FakeHost["toasts"] = [];
  const prompts: FakeHost["prompts"] = [];
  const forms: FakeHost["forms"] = [];
  const modals: Modal[] = [];
  const openedThreads: string[] = [];
  const openedUrls: string[] = [];
  const keptEdits: FakeHost["keptEdits"] = [];
  const clock = { now: 0, step: 1_000 };

  const client = {
    request: async (method: string, params: unknown) => {
      calls.push({ method, params });
      const handler = options.answers[method];
      if (handler === undefined) throw new Error(`no fake for ${method}`);
      return handler(params);
    },
    subscribe: (
      topic: { kind: string },
      handlers: { onSnapshot(value: unknown, seq: number): void },
    ) => {
      const snapshot = options.snapshots?.[topic.kind];
      if (snapshot !== undefined) handlers.onSnapshot(snapshot, 1);
      return () => {};
    },
  } as unknown as UrielClient;

  const host: ScreenHost = {
    client,
    state: () => state,
    set: (updater) => {
      state = updater(state);
    },
    toast: (kind, text) => {
      toasts.push({ kind, text });
    },
    openThread: async (threadId) => {
      openedThreads.push(threadId);
      state = { ...state, screen: "thread" };
    },
    openModal: (modal) => {
      modals.push(modal);
      state = { ...state, modal };
    },
    closeScreen: () => {
      state = { ...state, screen: "thread", modal: null };
    },
    prompt: (title, label, command, initial = "") => {
      prompts.push({ title, label, command, initial });
      state = {
        ...state,
        modal: {
          kind: "prompt",
          title,
          label,
          command,
          value: {
            text: initial,
            cursor: initial.length,
            history: [],
            historyIndex: null,
            stash: "",
          },
        },
      };
    },
    form: (title, fields, command) => {
      forms.push({ title, fields, command });
      const values: Record<string, string> = {};
      for (const field of fields) values[field.key] = field.value ?? "";
      state = { ...state, modal: { kind: "form", title, command, fields, index: 0, values } };
    },
    workspace: () => "C:/work/project",
    theme: () => theme,
    editText: async () => null,
    keepEdit: (title, text) => {
      keptEdits.push({ title, text });
      return `C:/temp/kept/${title}`;
    },
    openUrl: (url) => {
      openedUrls.push(url);
    },
    repaint: () => {},
    now: () => (clock.now += clock.step),
  };

  return {
    host,
    calls,
    toasts,
    prompts,
    forms,
    modals,
    openedThreads,
    openedUrls,
    keptEdits,
    clock,
    state: () => state,
    patch: (partial) => {
      state = { ...state, ...partial };
    },
    closeScreen: () => host.closeScreen(),
  };
}

/** A key press as `resolveKey` would receive it. */
export function press(name: string, extra: { ctrl?: boolean; shift?: boolean } = {}) {
  return { name, sequence: name.length === 1 ? name : undefined, ...extra };
}

/** The section ids that exist. */
export const SECTION_IDS: readonly ScreenId[] = [
  "teams",
  "councils",
  "layers",
  "playbook",
  "workflows",
  "schedules",
  "timers",
  "usage",
  "settings",
  "files",
  "pullRequests",
];
