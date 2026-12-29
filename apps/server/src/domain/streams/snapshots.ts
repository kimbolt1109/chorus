import {
  DEFAULT_PREFERENCES,
  PreferencesSchema,
  type AutomationSnapshot,
  type Preferences,
  type ProviderEntry,
  type RequestState,
  type ScheduleDelivery,
  type ShellSnapshot,
  type TeamSnapshot,
  type ThreadItem,
  type ThreadSnapshot,
} from "@chorus/core";

import type { StoreReader, StreamKey } from "@/domain/persistence/store.js";

import { teamRunForClients } from "./sentTeamRuns.js";
import { parseStreamKey } from "./streamKey.js";
import { readThreadWindow } from "./threadWindow.js";

const SHELL_TEAM_RUNS = 50;
/** Newest runs and questions the automation snapshot carries; events keep it current. */
const AUTOMATION_RUNS = 100;
/** Deliveries kept newest-first, matching the reducer's 200-delivery cap. */
const AUTOMATION_DELIVERIES = 200;

export interface SnapshotOptions {
  /** How many of the newest runs a thread snapshot carries at most; large ones make it fewer. */
  threadRuns: number;
  /** How many of the newest messages a team snapshot carries. */
  teamMessages: number;
  providers: () => ProviderEntry[];
  /** What a thread's owner has to know although it is not stored. */
  unsavedNotice?: (threadId: string) => ThreadItem | null;
}

export interface StreamSnapshot {
  /** The stream's head seq when the snapshot was read; resume with events after it. */
  seq: number;
  data: ShellSnapshot | ThreadSnapshot | TeamSnapshot | AutomationSnapshot | Preferences;
}

/** Null when the thread or team run behind the stream does not exist. */
export function readSnapshot(
  store: StoreReader,
  stream: StreamKey,
  options: SnapshotOptions,
): StreamSnapshot | null {
  const key = parseStreamKey(stream);
  const seq = store.headSeq(stream);
  switch (key.kind) {
    case "shell":
      return { seq, data: readShell(store, options) };
    case "automation":
      return { seq, data: readAutomation(store) };
    case "preferences":
      return { seq, data: store.getValue("preferences", PreferencesSchema) ?? DEFAULT_PREFERENCES };
    case "thread": {
      const data = readThread(store, key.id, options);
      return data === null ? null : { seq, data };
    }
    case "team": {
      const data = readTeam(store, key.id, options);
      return data === null ? null : { seq, data };
    }
  }
}

function readShell(store: StoreReader, options: SnapshotOptions): ShellSnapshot {
  return {
    projects: store.listProjects(),
    threads: store.listThreads({ includeArchived: false }),
    teamRuns: store.listTeamRuns({ limit: SHELL_TEAM_RUNS }).map(teamRunForClients),
    providers: options.providers(),
  };
}

function readThread(
  store: StoreReader,
  threadId: string,
  options: SnapshotOptions,
): ThreadSnapshot | null {
  const thread = store.getThread(threadId);
  if (thread === null) return null;
  // Messages that wait their turn take no place from the turns, least of all from the running one.
  const maxRuns = options.threadRuns + thread.queuedCount;
  const window = readThreadWindow(store, threadId, { maxRuns });
  const open = store.listRequests(threadId, { status: "open" });
  const notice = options.unsavedNotice?.(threadId) ?? null;
  return {
    thread,
    ...window,
    items: notice === null ? window.items : withNotice(window.items, notice),
    requests: mergeRequests(window.requests, open),
  };
}

/** A client changes only the first item with an id, so what is said now replaces what was stored. */
function withNotice(items: ThreadItem[], notice: ThreadItem): ThreadItem[] {
  return [...items.filter(({ item }) => item.id !== notice.item.id), notice];
}

function mergeRequests(inWindow: RequestState[], open: RequestState[]): RequestState[] {
  const seen = new Set(inWindow.map((state) => state.request.id));
  return [...inWindow, ...open.filter((state) => !seen.has(state.request.id))];
}

function readTeam(
  store: StoreReader,
  runId: string,
  options: SnapshotOptions,
): TeamSnapshot | null {
  const run = store.getTeamRun(runId);
  if (run === null) return null;
  return {
    run: teamRunForClients(run),
    tasks: store.listTeamTasks(runId),
    messages: store.listTeamMessages(runId, { limit: options.teamMessages }),
  };
}

/**
 * Deliveries are read newest first for the log, then reversed so the snapshot lists them the
 * way the reducer does: oldest first, capped at the same 200.
 */
function readAutomation(store: StoreReader): AutomationSnapshot {
  const deliveries: ScheduleDelivery[] = store.listScheduleDeliveries({
    limit: AUTOMATION_DELIVERIES,
  });
  return {
    workflows: store.listWorkflows(),
    runs: store.listWorkflowRuns({ limit: AUTOMATION_RUNS }),
    questions: store.listHumanQuestions({}),
    schedules: store.listScheduledTasks(),
    deliveries: deliveries.reverse(),
  };
}
