import type { UsageSummary, UsageSummaryRange } from "@chorus/core";

/** A reused summary is never older than the usage data's own refresh interval. */
export const USAGE_SUMMARY_MAX_AGE_MS = 600_000;

interface MemoEntry {
  inputsKey: string;
  writtenAtMs: number;
  summary: UsageSummary;
}

/** The last computed summary per range, reused while every summarized input is unchanged. */
export class UsageSummaryMemo {
  private readonly entries = new Map<UsageSummaryRange, MemoEntry>();

  read(range: UsageSummaryRange, inputsKey: string, nowMs: number): UsageSummary | null {
    const entry = this.entries.get(range);
    if (entry === undefined || entry.inputsKey !== inputsKey) return null;
    if (nowMs - entry.writtenAtMs >= USAGE_SUMMARY_MAX_AGE_MS) return null;
    return entry.summary;
  }

  write(range: UsageSummaryRange, inputsKey: string, nowMs: number, summary: UsageSummary): void {
    this.entries.set(range, { inputsKey, writtenAtMs: nowMs, summary });
  }
}
