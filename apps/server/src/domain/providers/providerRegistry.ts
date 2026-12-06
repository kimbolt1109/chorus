import {
  NotFoundError,
  ProviderProfileSchema,
  ValidationError,
  type ProviderAdapter,
  type ProviderEntry,
  type ProviderProfile,
  type ProviderStatus,
  type ShellEvent,
  type UsageSnapshot,
} from "@chorus/core";
import { z } from "zod";

import type { Store } from "@/domain/persistence/store.js";
import type { UnitOfWork } from "@/domain/streams/unitOfWork.js";
import { getLogger, type Logger } from "@/lib/logger.js";

import { defaultProviderProfiles } from "./defaultProfiles.js";
import type { AdapterFactory, ProviderRegistryPort } from "./providerPorts.js";

export const PROVIDER_PROFILES_KEY = "providers.profiles";
const DEFAULT_POLL_INTERVAL_MS = 60_000;
const PROFILES_SCHEMA = z.array(ProviderProfileSchema);

export interface ProviderRegistryDeps {
  store: Store;
  unitOfWork: UnitOfWork;
  adapterFactory: AdapterFactory;
  logger?: Logger;
}

/** Owns configured provider profiles, lazily-created adapters, cached probe status and quota. */
export class ProviderRegistry implements ProviderRegistryPort {
  private readonly store: Store;
  private readonly unitOfWork: UnitOfWork;
  private readonly adapterFactory: AdapterFactory;
  private readonly logger: Logger;

  private readonly profiles = new Map<string, ProviderProfile>();
  private readonly adapters = new Map<string, ProviderAdapter>();
  private readonly statuses = new Map<string, ProviderStatus>();
  private readonly quotas = new Map<string, UsageSnapshot>();

  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private pollingInFlight = false;
  private closed = false;

  constructor(deps: ProviderRegistryDeps) {
    this.store = deps.store;
    this.unitOfWork = deps.unitOfWork;
    this.adapterFactory = deps.adapterFactory;
    this.logger = deps.logger ?? getLogger("providers.registry");

    const stored = this.store.getValue(PROVIDER_PROFILES_KEY, PROFILES_SCHEMA);
    const initial = stored ?? defaultProviderProfiles();
    if (stored === null) {
      this.store.transaction((tx) => {
        tx.setValue(PROVIDER_PROFILES_KEY, initial);
      });
    }
    for (const profile of initial) {
      this.profiles.set(profile.id, profile);
    }
  }

  listEntries(): ProviderEntry[] {
    return [...this.profiles.values()]
      .map((profile) => this.buildEntry(profile))
      .sort(compareEntries);
  }

  getEntry(profileId: string): ProviderEntry | null {
    const profile = this.profiles.get(profileId);
    return profile === undefined ? null : this.buildEntry(profile);
  }

  getAdapter(profileId: string): ProviderAdapter {
    const profile = this.profiles.get(profileId);
    if (profile === undefined) throw new NotFoundError("Provider profile", profileId);
    return this.getOrCreateAdapter(profile);
  }

  async probe(profileId: string): Promise<ProviderEntry> {
    const adapter = this.getAdapter(profileId);
    const status = await adapter.probe();
    const profile = this.profiles.get(profileId);
    if (profile === undefined) throw new NotFoundError("Provider profile", profileId);
    this.statuses.set(profileId, status);
    const entry = this.buildEntry(profile);
    this.emitUpserted(entry);
    return entry;
  }

  async refreshQuota(profileId: string): Promise<ProviderEntry> {
    const adapter = this.getAdapter(profileId);
    const quota = await adapter.readQuota();
    const profile = this.profiles.get(profileId);
    if (profile === undefined) throw new NotFoundError("Provider profile", profileId);
    if (quota !== null) {
      this.quotas.set(profileId, quota);
    }
    const entry = this.buildEntry(profile);
    this.emitUpserted(entry);
    return entry;
  }

  async saveProfile(profile: ProviderProfile): Promise<ProviderEntry> {
    const parsed = ProviderProfileSchema.safeParse(profile);
    if (!parsed.success) {
      throw new ValidationError(formatIssues(parsed.error));
    }
    const valid = parsed.data;
    const previous = this.profiles.get(valid.id);
    const nextAdapter = this.adapterFactory(valid);
    const statusCleared =
      previous !== undefined &&
      (previous.kind !== valid.kind ||
        previous.binaryPath !== valid.binaryPath ||
        previous.flavor !== valid.flavor);
    const nextStatus = statusCleared ? null : (this.statuses.get(valid.id) ?? null);
    const nextQuota = this.quotas.get(valid.id) ?? null;

    const entry: ProviderEntry = {
      profile: valid,
      capabilities: nextAdapter.capabilities(),
      status: nextStatus,
      quota: nextQuota,
    };

    const nextProfiles = new Map(this.profiles);
    nextProfiles.set(valid.id, valid);
    const event: ShellEvent = { type: "provider.upserted", entry };

    this.unitOfWork.run((tx) => {
      tx.setValue(PROVIDER_PROFILES_KEY, [...nextProfiles.values()]);
      tx.appendEvent("shell", event);
    });

    this.profiles.set(valid.id, valid);
    this.adapters.set(valid.id, nextAdapter);
    if (statusCleared) this.statuses.delete(valid.id);
    return entry;
  }

  async removeProfile(profileId: string): Promise<{ ok: true }> {
    if (!this.profiles.has(profileId)) {
      throw new NotFoundError("Provider profile", profileId);
    }
    const nextProfiles = new Map(this.profiles);
    nextProfiles.delete(profileId);
    const event: ShellEvent = { type: "provider.removed", profileId };

    this.unitOfWork.run((tx) => {
      tx.setValue(PROVIDER_PROFILES_KEY, [...nextProfiles.values()]);
      tx.appendEvent("shell", event);
    });

    this.profiles.delete(profileId);
    this.adapters.delete(profileId);
    this.statuses.delete(profileId);
    this.quotas.delete(profileId);
    return { ok: true };
  }

  recordLiveQuota(profileId: string, usage: UsageSnapshot): void {
    const profile = this.profiles.get(profileId);
    if (profile === undefined) return;
    this.quotas.set(profileId, usage);
    this.emitUpserted(this.buildEntry(profile));
  }

  startPolling(intervalMs: number = DEFAULT_POLL_INTERVAL_MS): void {
    if (this.closed) return;
    if (this.pollTimer !== null) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    const timer = setInterval(() => {
      void this.pollOnce();
    }, intervalMs);
    timer.unref();
    this.pollTimer = timer;
  }

  close(): void {
    this.closed = true;
    if (this.pollTimer !== null) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  private async pollOnce(): Promise<void> {
    if (this.pollingInFlight || this.closed) return;
    this.pollingInFlight = true;
    try {
      const targets = [...this.profiles.values()]
        .filter((profile) => profile.enabled && profile.kind !== "replay")
        .map((profile) => profile.id);
      for (const profileId of targets) {
        if (this.closed) break;
        try {
          await this.refreshQuota(profileId);
        } catch (error) {
          this.logger.warn("provider quota refresh failed during polling", { profileId, error });
        }
      }
    } finally {
      this.pollingInFlight = false;
    }
  }

  private getOrCreateAdapter(profile: ProviderProfile): ProviderAdapter {
    let adapter = this.adapters.get(profile.id);
    if (adapter === undefined) {
      adapter = this.adapterFactory(profile);
      this.adapters.set(profile.id, adapter);
    }
    return adapter;
  }

  private buildEntry(profile: ProviderProfile): ProviderEntry {
    const adapter = this.getOrCreateAdapter(profile);
    return {
      profile,
      capabilities: adapter.capabilities(),
      status: this.statuses.get(profile.id) ?? null,
      quota: this.quotas.get(profile.id) ?? null,
    };
  }

  private emitUpserted(entry: ProviderEntry): void {
    const event: ShellEvent = { type: "provider.upserted", entry };
    this.unitOfWork.run((tx) => {
      tx.appendEvent("shell", event);
    });
  }
}

function compareEntries(a: ProviderEntry, b: ProviderEntry): number {
  const labelA = a.profile.label.toLowerCase();
  const labelB = b.profile.label.toLowerCase();
  if (labelA !== labelB) return labelA < labelB ? -1 : 1;
  if (a.profile.id === b.profile.id) return 0;
  return a.profile.id < b.profile.id ? -1 : 1;
}

function formatIssues(error: z.ZodError): string {
  const detail = error.issues
    .map((issue) => {
      const path = issue.path.map(String).join(".");
      return path === "" ? issue.message : `${path}: ${issue.message}`;
    })
    .join("; ");
  return `Invalid provider profile: ${detail}`;
}
