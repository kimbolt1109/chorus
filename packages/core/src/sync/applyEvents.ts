import type { Run } from "../thread/threadModel.js";
import type {
  ProviderEntry,
  ShellEvent,
  ShellSnapshot,
  TeamEvent,
  TeamSnapshot,
  ThreadEvent,
  ThreadItem,
  ThreadSnapshot,
} from "./streams.js";

function compareText(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function compareFolded(a: string, b: string): number {
  return compareText(a.toLowerCase(), b.toLowerCase());
}

/**
 * Explicit sidebar order: threads with a custom order (positive `sortOrder`) come first, in
 * ascending order, and the rest keep the default `updatedAt` order. Two custom orders compare
 * directly; a custom order always beats the default order.
 */
function compareSortOrder(a: number, b: number): number {
  if (a > 0 && b > 0) return a - b;
  if (a > 0) return -1;
  if (b > 0) return 1;
  return 0;
}

function upsertById<T extends { id: string }>(list: readonly T[], next: T): T[] {
  const index = list.findIndex((entry) => entry.id === next.id);
  if (index === -1) return [...list, next];
  return list.map((entry, position) => (position === index ? next : entry));
}

function removeWhere<T>(list: readonly T[], isRemoved: (entry: T) => boolean): readonly T[] {
  return list.some(isRemoved) ? list.filter((entry) => !isRemoved(entry)) : list;
}

/** Applies one shell stream event. Never mutates `state`; returns it unchanged when nothing applies. */
export function applyShellEvent(state: ShellSnapshot, event: ShellEvent): ShellSnapshot {
  switch (event.type) {
    case "project.upserted":
      return {
        ...state,
        projects: upsertById(state.projects, event.project).sort(
          (a, b) => compareFolded(a.name, b.name) || compareText(a.id, b.id),
        ),
      };
    case "project.removed": {
      const projects = removeWhere(state.projects, (project) => project.id === event.projectId);
      return projects === state.projects ? state : { ...state, projects: [...projects] };
    }
    case "thread.upserted": {
      if (event.thread.archived) return withoutThread(state, event.thread.id);
      return {
        ...state,
        threads: upsertById(state.threads, event.thread).sort(
          (a, b) =>
            Number(b.pinned) - Number(a.pinned) ||
            compareSortOrder(a.sortOrder, b.sortOrder) ||
            compareText(b.updatedAt, a.updatedAt) ||
            compareText(a.id, b.id),
        ),
      };
    }
    case "thread.removed":
      return withoutThread(state, event.threadId);
    case "team.upserted":
      return {
        ...state,
        teamRuns: upsertById(state.teamRuns, event.run).sort(
          (a, b) => compareText(b.createdAt, a.createdAt) || compareText(a.id, b.id),
        ),
      };
    case "team.removed": {
      const teamRuns = removeWhere(state.teamRuns, (run) => run.id === event.runId);
      return teamRuns === state.teamRuns ? state : { ...state, teamRuns: [...teamRuns] };
    }
    case "provider.upserted":
      return { ...state, providers: sortProviders(upsertProvider(state.providers, event.entry)) };
    case "provider.removed": {
      const providers = removeWhere(
        state.providers,
        (entry) => entry.profile.id === event.profileId,
      );
      return providers === state.providers ? state : { ...state, providers: [...providers] };
    }
  }
}

function withoutThread(state: ShellSnapshot, threadId: string): ShellSnapshot {
  const threads = removeWhere(state.threads, (thread) => thread.id === threadId);
  return threads === state.threads ? state : { ...state, threads: [...threads] };
}

function upsertProvider(list: readonly ProviderEntry[], entry: ProviderEntry): ProviderEntry[] {
  const index = list.findIndex((existing) => existing.profile.id === entry.profile.id);
  if (index === -1) return [...list, entry];
  return list.map((existing, position) => (position === index ? entry : existing));
}

function sortProviders(list: ProviderEntry[]): ProviderEntry[] {
  return list.sort(
    (a, b) =>
      compareFolded(a.profile.label, b.profile.label) || compareText(a.profile.id, b.profile.id),
  );
}

/**
 * Applies one thread stream event. Returns null when the event removes this thread, and the
 * input state itself when the event concerns another thread.
 */
export function applyThreadEvent(state: ThreadSnapshot, event: ThreadEvent): ThreadSnapshot | null {
  switch (event.type) {
    case "thread.upserted":
      return event.thread.id === state.thread.id ? { ...state, thread: event.thread } : state;
    case "thread.removed":
      return event.threadId === state.thread.id ? null : state;
    case "run.upserted": {
      if (event.run.threadId !== state.thread.id) return state;
      const runs = upsertById(state.runs, event.run).sort(
        (a, b) => a.ordinal - b.ordinal || compareText(a.id, b.id),
      );
      return { ...state, runs };
    }
    case "item.upserted":
      return { ...state, items: upsertItem(state, { runId: event.runId, item: event.item }) };
    case "request.upserted": {
      if (event.request.threadId !== state.thread.id) return state;
      const requestId = event.request.request.id;
      const index = state.requests.findIndex((entry) => entry.request.id === requestId);
      const requests =
        index === -1
          ? [...state.requests, event.request]
          : state.requests.map((entry, position) => (position === index ? event.request : entry));
      return { ...state, requests };
    }
  }
}

function upsertItem(state: ThreadSnapshot, next: ThreadItem): ThreadItem[] {
  const { items, runs } = state;
  const existing = items.findIndex(
    (entry) => entry.runId === next.runId && entry.item.id === next.item.id,
  );
  if (existing !== -1) {
    return items.map((entry, position) => (position === existing ? next : entry));
  }
  return insertAt(items, insertionIndex(items, runs, next.runId), next);
}

function insertionIndex(items: readonly ThreadItem[], runs: readonly Run[], runId: string): number {
  const lastOfRun = items.findLastIndex((entry) => entry.runId === runId);
  if (lastOfRun !== -1) return lastOfRun + 1;

  const ordinals = new Map(runs.map((run) => [run.id, run.ordinal]));
  const ordinal = ordinals.get(runId);
  if (ordinal === undefined) return items.length;

  const firstLater = items.findIndex((entry) => {
    const entryOrdinal = ordinals.get(entry.runId);
    return entryOrdinal !== undefined && entryOrdinal > ordinal;
  });
  return firstLater === -1 ? items.length : firstLater;
}

function insertAt<T>(list: readonly T[], index: number, value: T): T[] {
  return [...list.slice(0, index), value, ...list.slice(index)];
}

/** Applies one team stream event; returns the input state when the event concerns another run. */
export function applyTeamEvent(state: TeamSnapshot, event: TeamEvent): TeamSnapshot {
  switch (event.type) {
    case "team.upserted": {
      if (event.run.id !== state.run.id) return state;
      return { ...state, run: event.run, tasks: orderTasks(state.tasks, event.run) };
    }
    case "task.upserted": {
      if (event.task.runId !== state.run.id) return state;
      return { ...state, tasks: orderTasks(upsertById(state.tasks, event.task), state.run) };
    }
    case "message.added": {
      if (event.message.runId !== state.run.id) return state;
      const { id, deliveredTo } = event.message;
      const held = state.messages.find((message) => message.id === id);
      if (held !== undefined) {
        // Sent again when an agent has been given it; nothing else of a message changes.
        if (held.deliveredTo?.join() === deliveredTo?.join()) return state;
        return { ...state, messages: upsertById(state.messages, { ...held, deliveredTo }) };
      }
      const messages = [...state.messages, event.message].sort(
        (a, b) => compareText(a.at, b.at) || compareText(a.id, b.id),
      );
      return { ...state, messages };
    }
  }
}

function orderTasks(tasks: TeamSnapshot["tasks"], run: TeamSnapshot["run"]): TeamSnapshot["tasks"] {
  const planIndex = new Map((run.plan?.tasks ?? []).map((task, index) => [task.id, index]));
  const ordered = [...tasks].sort((a, b) => {
    const indexA = planIndex.get(a.id);
    const indexB = planIndex.get(b.id);
    if (indexA !== undefined && indexB !== undefined) return indexA - indexB;
    if (indexA !== undefined) return -1;
    if (indexB !== undefined) return 1;
    return compareText(a.id, b.id);
  });
  return ordered.every((task, position) => task === tasks[position]) ? tasks : ordered;
}
