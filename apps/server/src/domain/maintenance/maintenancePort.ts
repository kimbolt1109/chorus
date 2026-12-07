import type { MaintenanceDiagnostics, ReclaimResult, RpcParams } from "@chorus/core";

export interface MaintenanceServicePort {
  /** Uptime, memory, database size and counts, active children and the recent server logs. */
  diagnostics(): MaintenanceDiagnostics;
  /** Counts (dry run) or deletes the old events and usage records, then compacts the file. */
  reclaim(params: RpcParams<"maintenance.reclaim">): ReclaimResult;
  /** Interrupts a running thread or closes one open terminal. */
  stopChild(params: RpcParams<"maintenance.stopChild">): Promise<{ ok: true }>;
}
