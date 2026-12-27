import { ConflictError, type TeamAction } from "@chorus/core";

interface Claim {
  runId: string;
  taskId: string;
  released: Promise<void>;
}

/**
 * The tasks someone is changing right now. A change takes seconds, because it saves and removes
 * folders, and a second one in the middle of it would start a second worker or merge skipped work.
 */
export class TaskClaims {
  private readonly held = new Map<string, Claim>();

  has(runId: string, taskId: string): boolean {
    return this.held.has(claimKey(runId, taskId));
  }

  assertFree(runId: string, taskId: string): void {
    if (this.has(runId, taskId)) throw new ConflictError("This task is already being changed");
  }

  /** Runs `change` with the task claimed. The claim is taken before anything is awaited. */
  async hold<T>(runId: string, taskId: string, change: () => Promise<T>): Promise<T> {
    this.assertFree(runId, taskId);
    const key = claimKey(runId, taskId);
    let release = (): void => undefined;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.held.set(key, { runId, taskId, released });
    try {
      return await change();
    } finally {
      this.held.delete(key);
      release();
    }
  }

  /** Waits until no task of the run, or of any run, is being changed. */
  async released(runId?: string): Promise<void> {
    const claims = [...this.held.values()].filter((c) => runId === undefined || c.runId === runId);
    await Promise.all(claims.map((claim) => claim.released));
  }

  /** The actions that leave every claimed task alone. */
  withoutClaimed(runId: string, actions: readonly TeamAction[]): TeamAction[] {
    return actions.filter((action) => !("taskId" in action) || !this.has(runId, action.taskId));
  }
}

function claimKey(runId: string, taskId: string): string {
  return JSON.stringify([runId, taskId]);
}
