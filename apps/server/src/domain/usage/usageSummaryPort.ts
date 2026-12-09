import type {
  ProviderProfile,
  UsageScanState,
  UsageSummary,
  UsageSummaryRange,
} from "@chorus/core";

export interface UsageSummaryServicePort {
  /** What the tools' own records say, for the range, with the share that ran through Chorus. */
  summary(params: { range: UsageSummaryRange }): UsageSummary;
  /** Runs one scan of the tools' records, or waits for the one already running. */
  rescan(): Promise<UsageScanState>;
}

/** A provider session id that has just become known for a Chorus thread or team task. */
export interface ProviderSessionNote {
  threadId: string;
  nativeSessionId: string;
  profile: Pick<ProviderProfile, "id" | "kind" | "flavor">;
}

/** Remembers which sessions of other tools Chorus started, so their usage can be marked "via Chorus". */
export interface ProviderSessionLedgerPort {
  note(session: ProviderSessionNote): void;
}
