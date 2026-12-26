import { worktreePathKey } from "@/domain/threads/threadWorkspace.js";

/** Runs the work on one project's checkout one at a time, in the order it was asked for. */
export class ProjectQueue {
  private readonly last = new Map<string, Promise<unknown>>();

  run<T>(projectPath: string, work: () => Promise<T>): Promise<T> {
    const key = worktreePathKey(projectPath);
    const turn = (this.last.get(key) ?? Promise.resolve()).then(work, work);
    const settled = turn
      .catch(() => undefined)
      .then(() => {
        if (this.last.get(key) === settled) this.last.delete(key);
      });
    this.last.set(key, settled);
    return turn;
  }
}
