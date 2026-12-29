import type {
  Preferences,
  ProviderProfile,
  UsageScanState,
  UsageSourceId,
  UsageSummary,
  UsageSummaryRange,
} from "@chorus/core";

import type { Store } from "@/domain/persistence/store.js";
import type { ClaudeLifetimePort } from "@/domain/usage/claudeLifetime.js";
import type { CodexThreadTotalsPort } from "@/domain/usage/codexThreadTotals.js";
import type { ExternalUsageSource } from "@/domain/usage/externalUsage.js";
import type { UsageScanReport } from "@/domain/usage/externalUsageScanner.js";
import { UsageSummaryMemo } from "@/domain/usage/usageSummaryMemo.js";
import { localDay, summarizeUsage } from "@/domain/usage/usageSummary.js";
import type {
  ProviderSessionLedgerPort,
  ProviderSessionNote,
  UsageSummaryServicePort,
} from "@/domain/usage/usageSummaryPort.js";
import { getLogger, type Logger } from "@/lib/logger.js";

const DEFAULT_INTERVAL_MS = 600_000;
const DEFAULT_FIRST_DELAY_MS = 5_000;
/** Every Chorus usage record, whatever its age: the summary applies the range itself. */
const FROM_THE_START = new Date(0).toISOString();

/** The part of the store a summary reads. */
export type UsageSummaryStore = Pick<
  Store,
  | "iterateExternalUsage"
  | "listUsageRecords"
  | "listProjects"
  | "listProviderSessionIds"
  | "earliestProviderSessionAt"
  | "usageDataVersion"
>;

export interface UsageSummaryServiceDeps {
  store: UsageSummaryStore;
  /** The existing scanner; it feeds the stored rows this service summarises. */
  scanner: { scan(): Promise<UsageScanReport[]>; cancel?(): void };
  getPreferences: () => Preferences;
  now: () => Date;
  /** Claude Code's own running totals, which hold the history of transcripts it has deleted. */
  claudeLifetime?: ClaudeLifetimePort;
  /** Codex's own per-thread totals, which hold the threads whose rollout files it has deleted. */
  codexThreads?: CodexThreadTotalsPort;
  logger?: Logger;
}

export interface UsageScanTimerOptions {
  intervalMs?: number;
  firstDelayMs?: number;
}

/** Turns the stored rows of other tools, and Chorus's own records, into the usage summary. */
export class UsageSummaryService implements UsageSummaryServicePort {
  private readonly logger: Logger;
  private current: Promise<UsageScanState> | null = null;
  private lastFinishedAt: string | null = null;
  private readonly lastReadAt: Partial<Record<ExternalUsageSource, string>> = {};
  private timer: NodeJS.Timeout | null = null;
  private readonly memo = new UsageSummaryMemo();
  /** Bumped by `start` and `stop`, so a pass that ends after either one does not re-arm a timer. */
  private generation = 0;

  constructor(private readonly deps: UsageSummaryServiceDeps) {
    this.logger = deps.logger ?? getLogger("usage.summary");
  }

  summary(params: { range: UsageSummaryRange }): UsageSummary {
    const { store } = this.deps;
    const now = this.deps.now();
    const customPrices = this.deps.getPreferences().customPrices;
    const projects = store.listProjects().map(({ id, path }) => ({ id, path }));
    const lastReadAt = { ...this.lastReadAt };
    const scan = this.scanState();
    const lifetime = this.deps.claudeLifetime?.read() ?? null;
    const codexThreads = this.deps.codexThreads?.read() ?? null;
    // The scan's state and times are left out: a pass that added no rows changes nothing else.
    const inputsKey = JSON.stringify([
      localDay(now),
      store.usageDataVersion(),
      customPrices,
      projects,
      lifetime,
      codexThreads,
    ]);
    const nowMs = now.getTime();
    const reused = this.memo.read(params.range, inputsKey, nowMs);
    if (reused !== null) return withScanFacts(reused, scan, lastReadAt);
    const summary = summarizeUsage({
      range: params.range,
      now,
      rows: store.iterateExternalUsage(null),
      chorusRecords: store.listUsageRecords(FROM_THE_START),
      chorusSessionIds: {
        claude_code: new Set(store.listProviderSessionIds("claude_code")),
        codex: new Set(store.listProviderSessionIds("codex")),
        opencode: new Set(store.listProviderSessionIds("opencode")),
      },
      ledgerSince: store.earliestProviderSessionAt(),
      customPrices,
      projects,
      lastReadAt,
      scan,
      lifetime,
      codexThreads,
    });
    this.memo.write(params.range, inputsKey, nowMs, summary);
    return summary;
  }

  /** One scan; a call made while a scan runs waits for that scan and shares its outcome. */
  rescan(): Promise<UsageScanState> {
    if (this.current !== null) return this.current;
    const pass = this.runScan().finally(() => {
      this.current = null;
    });
    this.current = pass;
    return pass;
  }

  /** Scans after `firstDelayMs`, then `intervalMs` after each scan ends. */
  start(options: UsageScanTimerOptions = {}): void {
    const intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
    const firstDelayMs = options.firstDelayMs ?? DEFAULT_FIRST_DELAY_MS;
    this.clearTimer();
    this.generation += 1;
    this.arm(this.generation, firstDelayMs, intervalMs);
  }

  /** Clears the timer and waits for the scan that is running, if there is one. */
  async stop(): Promise<void> {
    this.generation += 1;
    this.clearTimer();
    const running = this.current;
    if (running === null) return;
    this.deps.scanner.cancel?.();
    await running.catch(() => undefined);
  }

  private async runScan(): Promise<UsageScanState> {
    const reports = await this.deps.scanner.scan();
    const finishedAt = this.deps.now().toISOString();
    for (const report of reports) this.lastReadAt[report.source] = finishedAt;
    this.lastFinishedAt = finishedAt;
    return { running: false, lastFinishedAt: finishedAt };
  }

  private scanState(): UsageScanState {
    return { running: this.current !== null, lastFinishedAt: this.lastFinishedAt };
  }

  private arm(generation: number, delayMs: number, intervalMs: number): void {
    const timer = setTimeout(() => {
      this.timer = null;
      void this.tick(generation, intervalMs);
    }, delayMs);
    timer.unref();
    this.timer = timer;
  }

  private async tick(generation: number, intervalMs: number): Promise<void> {
    try {
      await this.rescan();
    } catch (error: unknown) {
      this.logger.warn("usage scan failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    if (generation === this.generation) this.arm(generation, intervalMs, intervalMs);
  }

  private clearTimer(): void {
    if (this.timer === null) return;
    clearTimeout(this.timer);
    this.timer = null;
  }
}

/** A reused summary carrying the scan's state and read times as they are now. */
function withScanFacts(
  summary: UsageSummary,
  scan: UsageScanState,
  lastReadAt: Readonly<Partial<Record<ExternalUsageSource, string>>>,
): UsageSummary {
  const readAt = (source: UsageSourceId): string | null =>
    source === "antigravity" ? null : (lastReadAt[source] ?? null);
  const isCurrent =
    summary.scan.running === scan.running &&
    summary.scan.lastFinishedAt === scan.lastFinishedAt &&
    summary.bySource.every((entry) => entry.coverage.lastReadAt === readAt(entry.source));
  if (isCurrent) return summary;
  return {
    ...summary,
    scan,
    bySource: summary.bySource.map((entry) => ({
      ...entry,
      coverage: { ...entry.coverage, lastReadAt: readAt(entry.source) },
    })),
  };
}

export interface ProviderSessionLedgerDeps {
  store: { recordProviderSession: Store["recordProviderSession"] };
  clock: () => string;
}

/** Writes the sessions Chorus starts into the store, so their usage can be marked "via Chorus". */
export class ProviderSessionLedger implements ProviderSessionLedgerPort {
  constructor(private readonly deps: ProviderSessionLedgerDeps) {}

  note(session: ProviderSessionNote): void {
    const source = ledgerSourceFor(session.profile);
    if (source === null) return;
    this.deps.store.recordProviderSession({
      source,
      sessionId: session.nativeSessionId,
      threadId: session.threadId,
      at: this.deps.clock(),
    });
  }
}

/**
 * The tool whose own records hold this profile's sessions, or null when none do. Antigravity keeps
 * no records, so its usage comes from Chorus's own and it has no session ledger.
 */
export function ledgerSourceFor(
  profile: Pick<ProviderProfile, "kind" | "flavor">,
): ExternalUsageSource | null {
  switch (profile.kind) {
    case "claude":
      return "claude_code";
    case "codex":
      return "codex";
    case "acp":
      return profile.flavor === "opencode" ? "opencode" : null;
    default:
      return null;
  }
}
