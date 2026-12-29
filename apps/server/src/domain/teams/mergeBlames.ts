import type { MergeBlame } from "@chorus/core";

import type { TeamPersistence } from "./teamPersistence.js";

/** The merges of a run after which its check failed, or failed in another way, oldest first. */
export interface MergeBlames {
  get(runId: string): readonly MergeBlame[];
  set(runId: string, blames: MergeBlame[]): void;
}

/** Blames noted on the run record itself, so that a restart still knows them. */
export function mergeBlamesOn(
  persistence: Pick<TeamPersistence, "getRun" | "updateRun">,
): MergeBlames {
  return {
    get: (runId) => persistence.getRun(runId)?.checkBrokenBy ?? [],
    set: (runId, blames) => {
      const checkBrokenBy = blames.length === 0 ? undefined : blames;
      persistence.updateRun(runId, (run) => ({ ...run, checkBrokenBy }));
    },
  };
}

export function mergeBlamesInMemory(): MergeBlames {
  const byRun = new Map<string, MergeBlame[]>();
  return {
    get: (runId) => byRun.get(runId) ?? [],
    set: (runId, blames) => void byRun.set(runId, blames),
  };
}
