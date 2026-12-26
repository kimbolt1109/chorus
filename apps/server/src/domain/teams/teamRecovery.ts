import type { Project, TeamRun, TeamTask } from "@chorus/core";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import type { Store } from "@/domain/persistence/store.js";
import type { ProviderRegistryPort } from "@/domain/providers/providerPorts.js";
import type { Logger } from "@/lib/logger.js";

import { undoInterruptedCheck } from "./checkRestore.js";
import type { TeamIntegration } from "./teamIntegration.js";
import { buildRoutingContext, type TeamPersistence } from "./teamPersistence.js";
import type { TeamRunDriver } from "./teamRunDriver.js";
import { describeError } from "./teamSessionPool.js";

export interface TeamRecoveryDeps {
  store: Store;
  git: WorkspaceGit;
  providers: Pick<ProviderRegistryPort, "listEntries">;
  persistence: TeamPersistence;
  integration: TeamIntegration;
  driverFor: (runId: string) => TeamRunDriver;
  logger: Logger;
}

/**
 * Picks up the runs that were going on when Uriel stopped. Their folders are looked after first,
 * before any agent or check runs in them, so until then a run belongs to its recovery alone.
 */
export class TeamRecovery {
  private readonly underWay = new Map<string, Promise<void>>();
  private closed = false;

  constructor(private readonly deps: TeamRecoveryDeps) {}

  recoverAll(): void {
    for (const run of this.deps.store.listTeamRuns({ activeOnly: true })) {
      if (run.status === "planning") {
        this.deps.driverFor(run.id).startPlanning({ preserveMerged: true });
      } else if (run.status === "integrating" || run.status === "running") {
        this.begin(run);
      }
    }
  }

  isRecovering(runId: string): boolean {
    return this.underWay.has(runId);
  }

  /** Waits until the run is picked up; at once when it is not being recovered. */
  async settled(runId: string): Promise<void> {
    await this.underWay.get(runId);
  }

  /** Starts nothing more, and waits for the folder work that already began. */
  async close(): Promise<void> {
    this.closed = true;
    await Promise.all(this.underWay.values());
  }

  private begin(run: TeamRun): void {
    const recovery = this.recover(run)
      .catch((error: unknown) => this.giveUp(run, error))
      .finally(() => this.underWay.delete(run.id));
    this.underWay.set(run.id, recovery);
  }

  private async recover(run: TeamRun): Promise<void> {
    const project = this.deps.store.getProject(run.projectId);
    if (project !== null) await this.undoChecks(run, project);
    if (this.closed) return;
    if (run.status === "integrating") {
      this.deps.driverFor(run.id).startIntegration();
      return;
    }
    const routing = buildRoutingContext(
      this.deps.providers.listEntries(),
      {},
      run.options.usageCutoffPercent,
    );
    const hadMerging = this.deps.persistence.resetInterruptedTasks(run, routing);
    this.deps.driverFor(run.id).startRunning({ abortDanglingMerge: hadMerging });
  }

  private giveUp(run: TeamRun, error: unknown): void {
    this.deps.logger.error("could not pick a team run up again", { runId: run.id, error });
    this.deps.persistence.updateRun(run.id, (current) => ({
      ...current,
      status: "failed",
      failure: {
        class: "provider_error",
        message: `Could not pick this run up after a restart: ${describeError(error)}`.slice(
          0,
          4096,
        ),
        retryable: true,
      },
    }));
  }

  /** The next check of a folder replaces the copy this restores from, so it comes before all else. */
  private async undoChecks(run: TeamRun, project: Project): Promise<void> {
    const { persistence, integration } = this.deps;
    for (const task of persistence.listTasks(run.id)) {
      // Only a review checks a task's folder; in any other state its files are someone's work.
      const cwd = task.status === "in_review" ? this.folderOf(task) : null;
      if (cwd === null) continue;
      const label = `Task "${task.planned.id}"`;
      await this.undoCheck(run, { cwd, scope: `team/${run.id}/${task.id}`, label });
    }
    const cwd = await integration.existingWorktree(run, project.path);
    if (cwd === null) return;
    await this.undoCheck(run, { cwd, scope: `team/${run.id}/integration`, label: "Integration" });
  }

  private async undoCheck(
    run: TeamRun,
    { cwd, scope, label }: { cwd: string; scope: string; label: string },
  ): Promise<void> {
    const post = (text: string) => this.deps.persistence.postSystem(run.id, `${label}: ${text}`);
    const onReplaced = (note: string) => post(`the check was cut off when Uriel stopped; ${note}`);
    try {
      await undoInterruptedCheck(this.deps.git, { cwd, scope, onReplaced });
    } catch (error) {
      this.deps.logger.warn("could not undo a check that was cut off", { cwd, error });
      post(
        `the check was cut off when Uriel stopped, and what it changed could not be put back (${describeError(error)}). Look at ${cwd} before you merge this run.`,
      );
    }
  }

  private folderOf(task: TeamTask): string | null {
    const thread =
      task.activeThreadId === null ? null : this.deps.store.getThread(task.activeThreadId);
    return thread?.worktree?.path ?? task.pipeline?.worktreePath ?? null;
  }
}
