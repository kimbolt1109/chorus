import type { RunStatus } from "@chorus/core";

const OPEN_RUN_STATUSES: ReadonlySet<RunStatus> = new Set(["queued", "running", "waiting"]);

/** A delivery on its way or whose run has not ended; `runId` is null until the prompt was sent. */
export interface ScheduledSession {
  readonly taskId: string;
  readonly profileId: string;
  threadId: string | null;
  runId: string | null;
}

export interface ScheduledSessionsDeps {
  /** The run's status, or null when it no longer exists. */
  runStatus: (runId: string) => RunStatus | null;
  /** How many sessions the account may have open at once. */
  limitFor: (profileId: string) => number;
}

/**
 * The sessions scheduled prompts keep open. A run that waits for an answer never ends by itself, so
 * without this every slot of a night would open one more CLI process. It lives in memory because a
 * restart ends every run.
 */
export class ScheduledSessions {
  private readonly open = new Set<ScheduledSession>();
  private readonly deps: ScheduledSessionsDeps;

  constructor(deps: ScheduledSessionsDeps) {
    this.deps = deps;
  }

  /** Counts a delivery from its first moment, so two that are due together see each other. */
  begin(taskId: string, profileId: string, threadId: string | null): ScheduledSession {
    const session: ScheduledSession = { taskId, profileId, threadId, runId: null };
    this.open.add(session);
    return session;
  }

  /** Forgets a delivery that sent no prompt. */
  drop(session: ScheduledSession): void {
    this.open.delete(session);
  }

  isTaskOpen(taskId: string): boolean {
    return this.current().some((session) => session.taskId === taskId);
  }

  /** The account's limit when one more session would pass it, otherwise null. */
  limitReached(profileId: string, threadId: string | null): number | null {
    const sessions = this.current().filter((session) => session.profileId === profileId);
    if (threadId !== null && sessions.some((session) => session.threadId === threadId)) return null;
    const threads = new Set(sessions.map((session) => session.threadId ?? session));
    const limit = this.deps.limitFor(profileId);
    return threads.size >= limit ? limit : null;
  }

  private current(): ScheduledSession[] {
    for (const session of this.open) {
      if (session.runId === null) continue;
      const status = this.deps.runStatus(session.runId);
      if (status === null || !OPEN_RUN_STATUSES.has(status)) this.open.delete(session);
    }
    return [...this.open];
  }
}
