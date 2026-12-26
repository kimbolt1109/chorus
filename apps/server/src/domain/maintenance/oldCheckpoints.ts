import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import type { Store } from "@/domain/persistence/store.js";
import type { UnitOfWork } from "@/domain/streams/unitOfWork.js";
import { forgetCheckpoints } from "@/domain/threads/forgetCheckpoints.js";
import { getLogger, type Logger } from "@/lib/logger.js";

const CHECKPOINT_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
/** `<thread>/<turn>`. A team's own copies of files, `team/...`, are not chat checkpoints. */
const CHAT_CHECKPOINT = /^(?!team\/)[^/]+\/([^/]+)$/;

export interface OldCheckpointsPort {
  /** Counts, or deletes, the chat checkpoints older than thirty days in every project. */
  reclaim(now: number, dryRun: boolean): Promise<number>;
}

export interface OldCheckpointsDeps {
  store: Store;
  unitOfWork: UnitOfWork;
  git: Pick<WorkspaceGit, "isRepository" | "listCheckpoints" | "dropCheckpoints">;
  logger?: Logger;
}

/**
 * Finds the checkpoints of chat turns that ended long ago, and of chats deleted since. Without its
 * checkpoint a turn can no longer be undone or show what it changed, so only the owner's own request
 * deletes any.
 */
export class OldCheckpoints implements OldCheckpointsPort {
  private readonly logger: Logger;

  constructor(private readonly deps: OldCheckpointsDeps) {
    this.logger = deps.logger ?? getLogger("maintenance");
  }

  async reclaim(now: number, dryRun: boolean): Promise<number> {
    const { store, unitOfWork, git } = this.deps;
    // Two projects can share one repository, and with it every checkpoint.
    const counted = new Set<string>();
    for (const { path } of store.listProjects()) {
      try {
        if (!(await git.isRepository(path))) continue;
        const old = (await git.listCheckpoints(path))
          .filter(({ createdAtMs }) => now - createdAtMs > CHECKPOINT_RETENTION_MS)
          .map(({ name }) => name)
          .filter((name) => !counted.has(name) && this.isOfEndedTurn(name));
        if (!dryRun && old.length > 0) {
          // First, so that no turn offers a checkpoint that is gone if this stops halfway.
          forgetCheckpoints(
            unitOfWork,
            old.map((name) => turnOf(name) ?? ""),
          );
          await git.dropCheckpoints(path, old);
        }
        for (const name of old) counted.add(name);
      } catch (error) {
        this.logger.warn("could not look through the checkpoints of a project", { path, error });
      }
    }
    return counted.size;
  }

  private isOfEndedTurn(name: string): boolean {
    const turnId = turnOf(name);
    if (turnId === null) return false;
    const turn = this.deps.store.getRun(turnId);
    return turn === null || turn.endedAt !== null;
  }
}

function turnOf(name: string): string | null {
  return CHAT_CHECKPOINT.exec(name)?.[1] ?? null;
}
