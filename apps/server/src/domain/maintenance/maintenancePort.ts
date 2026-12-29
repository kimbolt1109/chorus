import type { MaintenanceDiagnostics, ReclaimResult, RpcParams } from "@chorus/core";

export interface MaintenanceServicePort {
  /** Uptime, memory, database size and counts, active children and the recent server logs. */
  diagnostics(): MaintenanceDiagnostics;
  /**
   * Counts (dry run) or deletes the old events, usage records and unused uploads, then compacts the
   * database. Old chat checkpoints are always counted, and deleted only when `params` says so.
   */
  reclaim(params: RpcParams<"maintenance.reclaim">): Promise<ReclaimResult>;
  /** Interrupts a running thread or closes one open terminal. */
  stopChild(params: RpcParams<"maintenance.stopChild">): Promise<{ ok: true }>;
}
