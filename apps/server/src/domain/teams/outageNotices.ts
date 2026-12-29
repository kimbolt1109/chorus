import type { Failure } from "@chorus/core";

import type { Store } from "@/domain/persistence/store.js";
import type { ProviderRegistryPort } from "@/domain/providers/providerPorts.js";
import { clockTime } from "@/lib/clockTime.js";

import type { OutageRetryHooks } from "./outageRetry.js";
import type { OutageWait } from "./providerOutages.js";
import type { TeamPersistence } from "./teamPersistence.js";

export interface OutageNoticesDeps {
  store: Pick<Store, "getThread">;
  providers: Pick<ProviderRegistryPort, "getEntry">;
  persistence: Pick<TeamPersistence, "note" | "postSystem" | "updateTask">;
}

/**
 * Tells the owner of a run once about each outage, and once about a turn that fails by itself. Marks
 * the tasks that wait.
 */
export class OutageNotices implements OutageRetryHooks {
  /** By run and account, or by thread for a turn that waits by itself, since when it has failed. */
  private readonly told = new Map<string, number>();

  constructor(private readonly deps: OutageNoticesDeps) {}

  profileOf = (threadId: string): string | null => {
    const thread = this.deps.store.getThread(threadId);
    return thread?.team == null ? null : thread.profileId;
  };

  onFirstWait = (threadId: string, failure: Failure): void => {
    const thread = this.deps.store.getThread(threadId);
    if (thread?.team == null) return;
    this.deps.persistence.postSystem(
      thread.team.runId,
      `"${thread.title}" hit a provider error (${failure.message}). Trying again in about 10 s.`,
    );
  };

  onLongWait = (threadId: string, wait: OutageWait, failure: Failure | null): void => {
    const thread = this.deps.store.getThread(threadId);
    if (thread?.team == null) return;
    const { runId, taskId } = thread.team;
    const { profileId, since, isAlone, hasCrashed = false } = wait;
    const nextTryAt = new Date(wait.nextTryAt).toISOString();
    if (taskId !== null) this.mark(runId, taskId, { profileId, nextTryAt });
    const key = isAlone || hasCrashed ? threadId : `${runId}\n${profileId}`;
    if (this.told.get(key) === since) return;
    this.told.set(key, since);
    const at = clockTime(nextTryAt);
    const why = failure === null ? "" : ` (${failure.message})`;
    const choices =
      taskId === null
        ? "You can also stop the run."
        : "You can also retry the task on another account, skip it, or stop the run.";
    const name = this.nameOf(profileId);
    const forHours = `tried again at ${at}, then every few minutes for up to 8 hours.`;
    let what = `${name} is unavailable${why}. "${thread.title}" waits and is ${forHours}`;
    if (isAlone)
      what = `${name} answers others, but not "${thread.title}"${why}. It is ${forHours}`;
    if (hasCrashed) {
      what =
        `"${thread.title}" stopped with an error ${wait.tries + 1} times${why}. ` +
        `It is tried again at ${at}, and given up after about half an hour.`;
    }
    this.deps.persistence.postSystem(runId, `${what} ${choices}`);
  };

  onOver = (threadId: string, outcome: { status: string }): void => {
    const thread = this.deps.store.getThread(threadId);
    if (thread?.team == null) return;
    const { runId, taskId } = thread.team;
    if (taskId !== null) this.mark(runId, taskId, undefined);
    const wasAlone = this.told.delete(threadId);
    if (outcome.status !== "completed") return;
    const { profileId } = thread;
    const wasOut = this.told.delete(`${runId}\n${profileId}`);
    if (wasAlone) {
      this.deps.persistence.postSystem(runId, `"${thread.title}" has an answer again and goes on.`);
    } else if (wasOut) {
      this.deps.persistence.postSystem(
        runId,
        `${this.nameOf(profileId)} answers again, so its work goes on.`,
      );
    }
  };

  private nameOf(profileId: string): string {
    return this.deps.providers.getEntry(profileId)?.profile.label ?? profileId;
  }

  private mark(
    runId: string,
    taskId: string,
    outage: { profileId: string; nextTryAt: string } | undefined,
  ): void {
    const { persistence } = this.deps;
    persistence.note(() => persistence.updateTask(runId, taskId, (task) => ({ ...task, outage })));
  }
}
