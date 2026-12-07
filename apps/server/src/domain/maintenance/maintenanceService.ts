import type {
  ActiveChildProcess,
  MaintenanceDiagnostics,
  Preferences,
  ReclaimResult,
  RpcParams,
} from "@chorus/core";

import type { Store } from "@/domain/persistence/store.js";
import type { TerminalServicePort } from "@/domain/terminals/terminalPort.js";
import type { ThreadServicePort } from "@/domain/threads/threadPorts.js";
import type { LogRingBuffer } from "@/lib/logBuffer.js";

import type { MaintenanceServicePort } from "./maintenancePort.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const RECENT_LOG_LIMIT = 100;

/** The slice of `ThreadService` maintenance needs; the rest of the service stays out of reach. */
export type MaintenanceThreadsPort = Pick<
  ThreadServicePort,
  "interrupt" | "closeThreadSession" | "listActiveSessions"
>;

export type MaintenanceTerminalsPort = Pick<TerminalServicePort, "close" | "listOpenTerminals">;

export interface MaintenanceServiceDeps {
  store: Store;
  threads: MaintenanceThreadsPort;
  terminals: MaintenanceTerminalsPort;
  preferences: () => Preferences;
  logs: LogRingBuffer;
  clock: () => string;
}

/** Reports server health and gives back the disk space that old events and usage records hold. */
export class MaintenanceService implements MaintenanceServicePort {
  constructor(private readonly deps: MaintenanceServiceDeps) {}

  diagnostics(): MaintenanceDiagnostics {
    const memory = process.memoryUsage();
    const stats = this.deps.store.readDbStats();
    return {
      uptimeSeconds: process.uptime(),
      memoryRssBytes: memory.rss,
      memoryHeapUsedBytes: memory.heapUsed,
      dbSizeBytes: stats.sizeBytes,
      dbReclaimableBytes: stats.reclaimableBytes,
      eventCount: stats.eventCount,
      usageRecordCount: stats.usageRecordCount,
      activeChildren: this.activeChildren(),
      recentLogs: this.deps.logs.recent(RECENT_LOG_LIMIT),
    };
  }

  reclaim(params: RpcParams<"maintenance.reclaim">): ReclaimResult {
    const { store } = this.deps;
    const now = Date.parse(this.deps.clock());
    const before = store.readDbStats();
    const pruneDays = params.pruneEventsOlderThanDays ?? 30;
    const eventsCutoff = new Date(now - pruneDays * DAY_MS).toISOString();
    const usageCutoff = new Date(
      now - this.deps.preferences().usageRetentionDays * DAY_MS,
    ).toISOString();

    if (params.dryRun ?? false) {
      return {
        dryRun: true,
        prunedEvents: store.countEvents(eventsCutoff),
        prunedUsageRecords: store.countUsageRecords(usageCutoff),
        beforeBytes: before.sizeBytes,
        afterBytes: before.sizeBytes,
        reclaimedBytes: before.reclaimableBytes,
      };
    }

    const prunedEvents = store.pruneEvents(eventsCutoff);
    const prunedUsageRecords = store.transaction((tx) => tx.pruneUsageRecords(usageCutoff));
    store.vacuum();
    const after = store.readDbStats();
    return {
      dryRun: false,
      prunedEvents,
      prunedUsageRecords,
      beforeBytes: before.sizeBytes,
      afterBytes: after.sizeBytes,
      reclaimedBytes: Math.max(0, before.sizeBytes - after.sizeBytes),
    };
  }

  async stopChild(params: RpcParams<"maintenance.stopChild">): Promise<{ ok: true }> {
    if (params.kind === "terminal") {
      this.deps.terminals.close({ terminalId: params.id });
      return { ok: true };
    }
    await this.deps.threads.interrupt({ threadId: params.id });
    await this.deps.threads.closeThreadSession(params.id);
    return { ok: true };
  }

  private activeChildren(): ActiveChildProcess[] {
    const threads = this.deps.threads.listActiveSessions().map((session) => ({
      kind: "thread" as const,
      id: session.id,
      label: session.label,
      profileId: session.profileId,
    }));
    const terminals = this.deps.terminals.listOpenTerminals().map((terminal) => ({
      kind: "terminal" as const,
      id: terminal.id,
      label: terminal.label,
      profileId: null,
    }));
    return [...threads, ...terminals];
  }
}
