import type {
  ActiveChildProcess,
  MaintenanceDiagnostics,
  Preferences,
  ReclaimResult,
  RpcParams,
} from "@chorus/core";

import type { AttachmentUsesPort } from "@/domain/attachments/attachmentUses.js";
import type { Store } from "@/domain/persistence/store.js";
import type { TerminalServicePort } from "@/domain/terminals/terminalPort.js";
import type { ThreadServicePort } from "@/domain/threads/threadPorts.js";
import type { LogRingBuffer } from "@/lib/logBuffer.js";
import { getLogger, type Logger } from "@/lib/logger.js";

import type { MaintenanceServicePort } from "./maintenancePort.js";
import type { OldCheckpointsPort } from "./oldCheckpoints.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const RECENT_LOG_LIMIT = 100;
/**
 * How long a stream's events are kept for replay. Everything they describe also lives in its own
 * table, and a reader whose cursor is older than this is sent a snapshot.
 */
const EVENT_RETENTION_DAYS = 30;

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
  attachments: Pick<AttachmentUsesPort, "reclaim">;
  checkpoints: OldCheckpointsPort;
  preferences: () => Preferences;
  logs: LogRingBuffer;
  clock: () => string;
  logger?: Logger;
}

/** Reports server health and gives back the disk space that old events and usage records hold. */
export class MaintenanceService implements MaintenanceServicePort {
  private readonly logger: Logger;
  private pruneTimer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly deps: MaintenanceServiceDeps) {
    this.logger = deps.logger ?? getLogger("maintenance");
  }

  /** Deletes the events past their retention and says how many there were. */
  pruneExpiredEvents(): number {
    const cutoff = Date.parse(this.deps.clock()) - EVENT_RETENTION_DAYS * DAY_MS;
    return this.deps.store.pruneEvents(new Date(cutoff).toISOString());
  }

  /** Prunes now and then daily. The freed pages are reused; only `reclaim` shrinks the file. */
  startTimers(intervalMs = DAY_MS): void {
    this.stopTimers();
    this.tryPrune();
    this.pruneTimer = setInterval(() => this.tryPrune(), intervalMs);
    this.pruneTimer.unref();
  }

  stopTimers(): void {
    if (this.pruneTimer === null) return;
    clearInterval(this.pruneTimer);
    this.pruneTimer = null;
  }

  private tryPrune(): void {
    try {
      this.pruneExpiredEvents();
    } catch (error: unknown) {
      this.logger.warn("event prune failed", { error });
    }
  }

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
      unreadableRows: this.deps.store.unreadableRowCount(),
      activeChildren: this.activeChildren(),
      recentLogs: this.deps.logs.recent(RECENT_LOG_LIMIT),
    };
  }

  async reclaim(params: RpcParams<"maintenance.reclaim">): Promise<ReclaimResult> {
    const { store } = this.deps;
    const now = Date.parse(this.deps.clock());
    const dryRun = params.dryRun ?? false;
    const oldCheckpoints = await this.deps.checkpoints.reclaim(
      now,
      dryRun || params.deleteOldCheckpoints !== true,
    );
    const before = store.readDbStats();
    const pruneDays = params.pruneEventsOlderThanDays ?? EVENT_RETENTION_DAYS;
    const eventsCutoff = new Date(now - pruneDays * DAY_MS).toISOString();
    const usageCutoff = new Date(
      now - this.deps.preferences().usageRetentionDays * DAY_MS,
    ).toISOString();

    const uploads = this.deps.attachments.reclaim(now, dryRun);
    const outsideDatabase = {
      unusedAttachments: uploads.files,
      unusedAttachmentBytes: uploads.bytes,
      oldCheckpoints,
    };

    if (dryRun) {
      return {
        dryRun: true,
        prunedEvents: store.countEvents(eventsCutoff),
        prunedUsageRecords: store.countUsageRecords(usageCutoff),
        beforeBytes: before.sizeBytes,
        afterBytes: before.sizeBytes,
        reclaimedBytes: before.reclaimableBytes,
        ...outsideDatabase,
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
      ...outsideDatabase,
    };
  }

  async stopChild(params: RpcParams<"maintenance.stopChild">): Promise<{ ok: true }> {
    if (params.kind === "terminal") {
      this.deps.terminals.close({ terminalId: params.id });
      return { ok: true };
    }
    try {
      await this.deps.threads.interrupt({ threadId: params.id });
    } catch (error) {
      // Closing the session ends what the CLI would not stop.
      this.logger.warn("a thread's work could not be stopped before its session closed", {
        threadId: params.id,
        error,
      });
    }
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
