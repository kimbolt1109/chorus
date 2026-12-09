import { getLogger, type Logger } from "@/lib/logger.js";

import type {
  ExternalUsageReader,
  ExternalUsageRow,
  ExternalUsageSource,
  UsageFileCursor,
} from "./externalUsage.js";

const BATCH_SIZE = 500;

export interface UsageScanReport {
  source: ExternalUsageSource;
  filesListed: number;
  filesRead: number;
  filesFailed: number;
  rowsWritten: number;
  skippedLines: number;
}

/** The part of the store a scan needs. */
export interface UsageScanStore {
  upsertExternalUsage(rows: readonly ExternalUsageRow[]): void;
  getUsageFileCursor(source: ExternalUsageSource, path: string): UsageFileCursor | null;
  saveUsageFileCursor(source: ExternalUsageSource, cursor: UsageFileCursor): void;
}

export interface ExternalUsageScannerDeps {
  readers: readonly ExternalUsageReader[];
  store: UsageScanStore;
  /** Called between files so a long scan never holds the event loop. Defaults to setImmediate. */
  pause?: () => Promise<void>;
  logger?: Logger;
}

/** Feeds the stored external usage from any set of readers, one file at a time. */
export class ExternalUsageScanner {
  private running: Promise<UsageScanReport[]> | null = null;
  private cancelRequested = false;
  private readonly pause: () => Promise<void>;
  private readonly logger: Logger;

  constructor(private readonly deps: ExternalUsageScannerDeps) {
    this.pause = deps.pause ?? yieldToEventLoop;
    this.logger = deps.logger ?? getLogger("usage.scan");
  }

  /** One pass over every reader. A second call while one is running returns the running pass. */
  scan(): Promise<UsageScanReport[]> {
    if (this.running !== null) return this.running;
    this.cancelRequested = false;
    const pass = this.runPass().finally(() => {
      this.running = null;
    });
    this.running = pass;
    return pass;
  }

  /**
   * Ends the running pass after the file it is reading, so shutting down never waits for a first
   * scan of gigabytes of transcripts. Finished files keep their cursors; the next pass goes on
   * from them.
   */
  cancel(): void {
    if (this.running !== null) this.cancelRequested = true;
  }

  private async runPass(): Promise<UsageScanReport[]> {
    const reports: UsageScanReport[] = [];
    let first = true;
    for (const reader of this.deps.readers) {
      if (this.cancelRequested) break;
      const report = emptyReport(reader.source);
      reports.push(report);
      const paths = await this.listFiles(reader);
      report.filesListed = paths.length;
      for (const path of paths) {
        if (!first) await this.pause();
        first = false;
        if (this.cancelRequested) break;
        await this.scanFile(reader, path, report);
      }
    }
    return reports;
  }

  private async listFiles(reader: ExternalUsageReader): Promise<string[]> {
    try {
      return await reader.listFiles();
    } catch (error) {
      this.logger.warn("Could not list a tool's usage files", {
        source: reader.source,
        error: describeError(error),
      });
      return [];
    }
  }

  /** Stores the file's rows, then its cursor; any failure leaves the cursor as it was. */
  private async scanFile(
    reader: ExternalUsageReader,
    path: string,
    report: UsageScanReport,
  ): Promise<void> {
    const { store } = this.deps;
    try {
      const previous = store.getUsageFileCursor(reader.source, path);
      const read = await reader.readFile(path, previous);
      for (let start = 0; start < read.rows.length; start += BATCH_SIZE) {
        const batch = read.rows.slice(start, start + BATCH_SIZE);
        store.upsertExternalUsage(batch);
        report.rowsWritten += batch.length;
      }
      store.saveUsageFileCursor(reader.source, read.cursor);
      report.filesRead += 1;
      report.skippedLines += read.skippedLines;
    } catch (error) {
      report.filesFailed += 1;
      this.logger.warn("Could not read a usage file", {
        source: reader.source,
        path,
        error: describeError(error),
      });
    }
  }
}

function emptyReport(source: ExternalUsageSource): UsageScanReport {
  return {
    source,
    filesListed: 0,
    filesRead: 0,
    filesFailed: 0,
    rowsWritten: 0,
    skippedLines: 0,
  };
}

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
