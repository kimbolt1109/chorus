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
  persistence: Pick<TeamPersistence, "postSystem" | "updateTask">;
}

/** Tells the owner of a run once about each outage, and marks the tasks that wait for its end. */
export class OutageNotices implements OutageRetryHooks {
  /** By run and account, the outage its owner was told of. */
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
    const { profileId, since } = wait;
    const nextTryAt = new Date(wait.nextTryAt).toISOString();
    if (taskId !== null) this.mark(runId, taskId, { profileId, nextTryAt });
    const key = `${runId}\n${profileId}`;
    if (this.told.get(key) === since) return;
    this.told.set(key, since);
    const why = failure === null ? "" : ` (${failure.message})`;
    const choices =
      taskId === null
        ? "You can also stop the run."
        : "You can also retry the task on another account, skip it, or stop the run.";
    this.deps.persistence.postSystem(
      runId,
      `${this.nameOf(profileId)} is unavailable${why}. "${thread.title}" waits and is tried again at ${clockTime(nextTryAt)}, then every few minutes for up to 8 hours. ${choices}`,
    );
  };

  onOver = (threadId: string, outcome: { status: string }): void => {
    const thread = this.deps.store.getThread(threadId);
    if (thread?.team == null) return;
    const { runId, taskId } = thread.team;
    if (taskId !== null) this.mark(runId, taskId, undefined);
    if (outcome.status !== "completed") return;
    const { profileId } = thread;
    if (!this.told.delete(`${runId}\n${profileId}`)) return;
    this.deps.persistence.postSystem(
      runId,
      `${this.nameOf(profileId)} answers again, so its work goes on.`,
    );
  };

  private nameOf(profileId: string): string {
    return this.deps.providers.getEntry(profileId)?.profile.label ?? profileId;
  }

  private mark(
    runId: string,
    taskId: string,
    outage: { profileId: string; nextTryAt: string } | undefined,
  ): void {
    this.deps.persistence.updateTask(runId, taskId, (task) => ({ ...task, outage }));
  }
}
