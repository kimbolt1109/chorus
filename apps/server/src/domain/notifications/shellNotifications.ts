import type { ShellEvent, ShellSnapshot, TeamRunStatus, Thread, ThreadStatus } from "@chorus/core";

/** What the owner is told. The same four fields the desktop shell's `chorus.notify` carries. */
export interface ShellNotification {
  /** Names the event that caused it, so one event can never notify twice. */
  id: string;
  title: string;
  body: string;
  /** The page a click on the notification opens. */
  route: string;
}

/** What the notifier remembers of the shell stream: the last status it saw of each thread and run. */
export interface ShellStatusLedger {
  threads: Map<string, ThreadStatus>;
  teams: Map<string, TeamRunStatus>;
  /** Threads with a turn in flight: counted as working agents. */
  working: Set<string>;
}

/** A turn is in flight while the thread starts, runs, or waits on the owner (as the sidebar counts). */
const WORKING_STATUSES: ReadonlySet<ThreadStatus> = new Set(["starting", "running", "waiting"]);

export function createStatusLedger(): ShellStatusLedger {
  return { threads: new Map(), teams: new Map(), working: new Set() };
}

/** Replaces what the ledger knows with a snapshot. A snapshot never notifies: it is how things stand. */
export function seedStatusLedger(ledger: ShellStatusLedger, snapshot: ShellSnapshot): void {
  ledger.threads.clear();
  ledger.teams.clear();
  ledger.working.clear();
  for (const thread of snapshot.threads) recordThread(ledger, thread);
  for (const run of snapshot.teamRuns) ledger.teams.set(run.id, run.status);
}

/**
 * How many agents are at work. Team conductors, workers, reviewers and judges are threads of their
 * own (`thread.team` is set), so counting threads counts them too.
 */
export function countWorkingAgents(ledger: ShellStatusLedger): number {
  return ledger.working.size;
}

function recordThread(ledger: ShellStatusLedger, thread: Thread): void {
  ledger.threads.set(thread.id, thread.status);
  if (!thread.archived && WORKING_STATUSES.has(thread.status)) ledger.working.add(thread.id);
  else ledger.working.delete(thread.id);
}

/**
 * A solo thread whose turn ended on its own: back to idle, or failed. A thread the owner stopped
 * says nothing, and team members stay quiet because their run notifies at its gates.
 */
function finishedTitle(previous: ThreadStatus | undefined, thread: Thread): string | null {
  if (previous === undefined || !WORKING_STATUSES.has(previous)) return null;
  if (thread.team !== null || thread.archived) return null;
  if (thread.status === "idle") return "Uriel — Thread finished";
  if (thread.status === "error") return "Uriel — Thread stopped with an error";
  return null;
}

function teamGateTitle(status: TeamRunStatus): string | null {
  if (status === "awaiting_plan_approval") return "Uriel — Team plan ready";
  if (status === "awaiting_final_approval") return "Uriel — Team run ready for review";
  return null;
}

/**
 * Applies one shell event to the ledger and returns the notification it earns, if any. A thread
 * notifies when it enters "waiting" (an approval or a question) and when a solo thread's turn ends
 * (finished or failed); a team run notifies when it enters a gate. Staying in the same status
 * never notifies again. `seq` is the event's place in the shell
 * stream, which makes the notification id unique to this event.
 */
export function buildNotificationForShellEvent(
  event: ShellEvent,
  seq: number,
  ledger: ShellStatusLedger,
): ShellNotification | null {
  if (event.type === "thread.upserted") {
    const previous = ledger.threads.get(event.thread.id);
    recordThread(ledger, event.thread);
    const title = event.thread.title.trim();
    const route = `/t/${encodeURIComponent(event.thread.id)}`;
    if (event.thread.status === "waiting" && previous !== "waiting") {
      return {
        id: `thread-waiting:${event.thread.id}:${seq}`,
        title: "Uriel — Approval needed",
        body: title.length > 0 ? title : "A thread is waiting for your input.",
        route,
      };
    }
    const ended = finishedTitle(previous, event.thread);
    if (ended === null) return null;
    return {
      id: `thread-${event.thread.status}:${event.thread.id}:${seq}`,
      title: ended,
      body: title.length > 0 ? title : "A thread has finished its turn.",
      route,
    };
  }
  if (event.type === "thread.removed") {
    ledger.threads.delete(event.threadId);
    ledger.working.delete(event.threadId);
    return null;
  }
  if (event.type === "team.upserted") {
    const previous = ledger.teams.get(event.run.id);
    ledger.teams.set(event.run.id, event.run.status);
    const title = previous === event.run.status ? null : teamGateTitle(event.run.status);
    if (title === null) return null;
    return {
      id: `team-${event.run.status}:${event.run.id}:${seq}`,
      title,
      body: event.run.goal.trim(),
      route: `/team/${encodeURIComponent(event.run.id)}`,
    };
  }
  if (event.type === "team.removed") ledger.teams.delete(event.runId);
  return null;
}
