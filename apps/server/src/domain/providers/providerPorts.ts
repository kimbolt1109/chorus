import type { ProviderAdapter, ProviderEntry, ProviderProfile, UsageSnapshot } from "@chorus/core";

export type AdapterFactory = (profile: ProviderProfile) => ProviderAdapter;

export interface ProviderRegistryPort {
  listEntries(): ProviderEntry[];
  getEntry(profileId: string): ProviderEntry | null;
  getAdapter(profileId: string): ProviderAdapter;
  probe(profileId: string): Promise<ProviderEntry>;
  refreshQuota(profileId: string): Promise<ProviderEntry>;
  saveProfile(profile: ProviderProfile): Promise<ProviderEntry>;
  removeProfile(profileId: string): Promise<{ ok: true }>;
  recordLiveQuota(profileId: string, usage: UsageSnapshot): void;
  /** Notes that a turn on this tool settled, so the next quota poll re-reads it. Empty ids are ignored. */
  noteTurnSettled(profileId: string): void;
  startPolling(intervalMs?: number): void;
  close(): Promise<void>;
}
