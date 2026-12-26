import type { UnitOfWork } from "@/domain/streams/unitOfWork.js";

import { emitThreadEvent } from "./threadRecovery.js";

/** Notes on these runs that their checkpoint is gone, so no client offers to go back to it. */
export function forgetCheckpoints(unitOfWork: UnitOfWork, runIds: readonly string[]): void {
  if (runIds.length === 0) return;
  unitOfWork.run((tx) => {
    for (const runId of runIds) {
      const current = tx.getRun(runId);
      if (current === null || current.checkpointRef === null) continue;
      const run = { ...current, checkpointRef: null };
      tx.putRun(run);
      emitThreadEvent(tx, run.threadId, { type: "run.upserted", run });
    }
  });
}
