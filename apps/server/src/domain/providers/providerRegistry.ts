import {
  NotFoundError,
  ProviderProfileSchema,
  ProviderStatusSchema,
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

import { defaultProviderProfiles, withoutUnfoundHermes } from "./defaultProfiles.js";
import type { AdapterFactory, ProviderRegistryPort } from "./providerPorts.js";
import { hasSameWindows, isQuotaReadDue, type QuotaReadFacts } from "./quotaWindows.js";

export const PROVIDER_PROFILES_KEY = "providers.profiles";
/** The last probe result per profile, so the next start shows models before the CLIs answer. */
export const PROVIDER_STATUSES_KEY = "providers.statuses";
/** Set once Hermes is only on when the owner wants it; before, it was on in every new profile list. */
export const HERMES_ASKS_FIRST_KEY = "providers.hermesAsksFirst";
/** How long `close()` waits for probes still running; slower CLIs are left to finish unheard. */
export const PROVIDER_CLOSE_GRACE_MS = 1_000;
const DEFAULT_POLL_INTERVAL_MS = 60_000;
/** A quota that has not changed is still sent this often, so a client that missed one catches up. */
export const QUOTA_HEARTBEAT_MS = 10 * 60_000;
const PROFILES_SCHEMA = z.array(ProviderProfileSchema);
const STATUSES_SCHEMA = z.record(z.string(), ProviderStatusSchema);

export interface ProviderRegistryDeps {
  store: Store;
  unitOfWork: UnitOfWork;
  adapterFactory: AdapterFactory;
  onQuotaUpdated?: () => void;
  logger?: Logger;
}

/** Owns configured provider profiles, lazily-created adapters, cached probe status and quota. */
export class ProviderRegistry implements ProviderRegistryPort {
  private readonly store: Store;
  private readonly unitOfWork: UnitOfWork;
  private readonly adapterFactory: AdapterFactory;
  private readonly onQuotaUpdated: (() => void) | undefined;
  private readonly logger: Logger;

  private readonly profiles = new Map<string, ProviderProfile>();
  private readonly adapters = new Map<string, ProviderAdapter>();
  private readonly statuses = new Map<string, ProviderStatus>();
  private readonly quotas = new Map<string, UsageSnapshot>();
  private readonly lastEmittedAt = new Map<string, number>();
  /** When a quota read last started per profile, stamped even when it returns nothing or throws. */
  private readonly lastReadAttemptAt = new Map<string, number>();
  /** When a turn last settled per profile, so the next poll re-reads a quota the turn spent. */
  private readonly turnSettledAt = new Map<string, number>();
  private readonly inFlight = new Set<Promise<unknown>>();

  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private pollingInFlight = false;
  private closed = false;

  constructor(deps: ProviderRegistryDeps) {
    this.store = deps.store;
    this.unitOfWork = deps.unitOfWork;
    this.adapterFactory = deps.adapterFactory;
    this.onQuotaUpdated = deps.onQuotaUpdated;
    this.logger = deps.logger ?? getLogger("providers.registry");

    const stored = this.store.getValue(PROVIDER_PROFILES_KEY, PROFILES_SCHEMA);
    const statuses = this.readStoredStatuses();
    const isUpToDate = this.store.getValue(HERMES_ASKS_FIRST_KEY, z.literal(true)) === true;
    const initial =
      stored === null
        ? defaultProviderProfiles()
        : isUpToDate
          ? stored
          : withoutUnfoundHermes(stored, statuses);
    if (stored === null || !isUpToDate) {
      this.store.transaction((tx) => {
        tx.setValue(PROVIDER_PROFILES_KEY, initial);
        tx.setValue(HERMES_ASKS_FIRST_KEY, true);
      });
    }
    for (const profile of initial) {
      this.profiles.set(profile.id, profile);
    }
    for (const [profileId, status] of Object.entries(statuses)) {
      if (this.profiles.has(profileId)) this.statuses.set(profileId, status);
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

  probe(profileId: string): Promise<ProviderEntry> {
    return this.trackInFlight(this.runProbe(profileId));
  }

  refreshQuota(profileId: string): Promise<ProviderEntry> {
    return this.trackInFlight(this.runRefreshQuota(profileId));
  }

  /** Triggers non-blocking probes of all enabled profiles (used after server listen). */
  probeEnabledInBackground(): void {
    if (this.closed) return;
    const targets = [...this.profiles.values()]
      .filter((profile) => profile.enabled)
      .map((profile) => profile.id);
    if (targets.length === 0) return;

    void this.trackInFlight(
      Promise.all(
        targets.map(async (profileId) => {
          if (this.closed) return;
          try {
            await this.probe(profileId);
          } catch (error) {
            if (!this.closed) {
              this.logger.warn("initial provider probe failed", { profileId, error });
            }
          }
        }),
      ),
    );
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
    if (statusCleared) {
      this.statuses.delete(valid.id);
      this.persistStatuses();
    }
    const switchedOn = previous === undefined || !previous.enabled || statusCleared;
    if (valid.enabled && switchedOn) this.probeInBackground(valid.id);
    return entry;
  }

  /** Checks a tool that was just switched on or pointed at a new binary, so its models arrive. */
  private probeInBackground(profileId: string): void {
    if (this.closed) return;
    void this.trackInFlight(
      this.runProbe(profileId).catch((error: unknown) => {
        if (!this.closed && this.profiles.has(profileId)) {
          this.logger.warn("provider probe after saving failed", { profileId, error });
        }
      }),
    );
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
    this.persistStatuses();
    this.quotas.delete(profileId);
    this.lastEmittedAt.delete(profileId);
    this.lastReadAttemptAt.delete(profileId);
    this.turnSettledAt.delete(profileId);
    return { ok: true };
  }

  recordLiveQuota(profileId: string, usage: UsageSnapshot): void {
    if (this.closed) return;
    const profile = this.profiles.get(profileId);
    if (profile === undefined) return;
    if (!this.storeQuota(profileId, usage)) return;
    this.emitUpserted(this.buildEntry(profile));
    this.notifyQuotaUpdated();
  }

  noteTurnSettled(profileId: string): void {
    if (profileId === "" || this.closed) return;
    this.turnSettledAt.set(profileId, Date.now());
  }

  startPolling(intervalMs: number = DEFAULT_POLL_INTERVAL_MS): void {
    if (this.closed) return;
    if (this.pollTimer !== null) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    const timer = setInterval(() => {
      void this.trackInFlight(this.pollOnce());
    }, intervalMs);
    timer.unref();
    this.pollTimer = timer;
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.pollTimer !== null) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.inFlight.size === 0) return;
    // A CLI that is slow to answer must not hold the whole app open: work still running after the
    // grace period is left to finish unheard (it checks `closed` before it touches anything).
    let graceTimer: NodeJS.Timeout | undefined;
    const grace = new Promise<"grace">((resolve) => {
      graceTimer = setTimeout(() => resolve("grace"), PROVIDER_CLOSE_GRACE_MS);
      graceTimer.unref();
    });
    const pending = this.inFlight.size;
    const outcome = await Promise.race([Promise.allSettled([...this.inFlight]), grace]);
    clearTimeout(graceTimer);
    if (outcome === "grace") {
      this.logger.debug("left provider work running at shutdown", { count: pending });
    }
  }

  private readStoredStatuses(): Record<string, ProviderStatus> {
    try {
      return this.store.getValue(PROVIDER_STATUSES_KEY, STATUSES_SCHEMA) ?? {};
    } catch (error) {
      this.logger.warn("ignored unreadable stored provider statuses", { error });
      return {};
    }
  }

  private persistStatuses(): void {
    try {
      this.store.transaction((tx) => {
        tx.setValue(PROVIDER_STATUSES_KEY, Object.fromEntries(this.statuses));
      });
    } catch (error) {
      this.logger.warn("could not save provider statuses", { error });
    }
  }

  private async runProbe(profileId: string): Promise<ProviderEntry> {
    const adapter = this.getAdapter(profileId);
    const initial = this.profiles.get(profileId);
    if (initial === undefined) throw new NotFoundError("Provider profile", profileId);
    if (this.closed) return this.buildEntry(initial);

    const status = await adapter.probe();
    if (this.closed) return this.buildEntry(initial);

    const profile = this.profiles.get(profileId);
    if (profile === undefined) throw new NotFoundError("Provider profile", profileId);
    this.statuses.set(profileId, status);
    this.persistStatuses();
    const entry = this.buildEntry(profile);
    this.emitUpserted(entry);
    return entry;
  }

  private async runRefreshQuota(profileId: string): Promise<ProviderEntry> {
    const adapter = this.getAdapter(profileId);
    const initial = this.profiles.get(profileId);
    if (initial === undefined) throw new NotFoundError("Provider profile", profileId);
    if (this.closed) return this.buildEntry(initial);

    this.lastReadAttemptAt.set(profileId, Date.now());
    const quota = await adapter.readQuota();
    if (this.closed) return this.buildEntry(initial);

    const profile = this.profiles.get(profileId);
    if (profile === undefined) throw new NotFoundError("Provider profile", profileId);
    const changed = quota !== null && this.storeQuota(profileId, quota);
    const entry = this.buildEntry(profile);
    if (changed) {
      this.emitUpserted(entry);
      this.notifyQuotaUpdated();
    }
    return entry;
  }

  /**
   * Keeps the newest snapshot (so `readAt` stays fresh) and says whether clients need to hear
   * about it: the first quota, different windows, or none sent for a heartbeat.
   */
  private storeQuota(profileId: string, usage: UsageSnapshot): boolean {
    const previous = this.quotas.get(profileId);
    this.quotas.set(profileId, usage);
    if (previous === undefined || !hasSameWindows(previous, usage)) return true;
    const lastEmittedAt = this.lastEmittedAt.get(profileId);
    return lastEmittedAt === undefined || Date.now() - lastEmittedAt >= QUOTA_HEARTBEAT_MS;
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
        // A read starts a CLI process; only read when the quota can have changed.
        if (!isQuotaReadDue(this.quotaReadFacts(profileId), Date.now())) continue;
        try {
          await this.refreshQuota(profileId);
        } catch (error) {
          if (!this.closed) {
            this.logger.warn("provider quota refresh failed during polling", { profileId, error });
          }
        }
      }
    } finally {
      this.pollingInFlight = false;
    }
  }

  /**
   * What the poll decides from: the later of the last read attempt and the stored snapshot's
   * own read time (which covers quotas reported live by a running turn), when a turn last
   * settled, and the stored windows' reset times.
   */
  private quotaReadFacts(profileId: string): QuotaReadFacts {
    const quota = this.quotas.get(profileId);
    const snapshotReadAt = quota === undefined ? null : Date.parse(quota.readAt);
    const candidates = [
      this.lastReadAttemptAt.get(profileId) ?? null,
      snapshotReadAt !== null && Number.isFinite(snapshotReadAt) ? snapshotReadAt : null,
    ].filter((value): value is number => value !== null);
    return {
      lastReadAtMs: candidates.length === 0 ? null : Math.max(...candidates),
      turnSettledAtMs: this.turnSettledAt.get(profileId) ?? null,
      resetsAtMs: (quota?.windows ?? []).flatMap((window) => {
        if (window.resetsAt === null) return [];
        const resetMs = Date.parse(window.resetsAt);
        return Number.isFinite(resetMs) ? [resetMs] : [];
      }),
    };
  }

  private trackInFlight<T>(promise: Promise<T>): Promise<T> {
    this.inFlight.add(promise);
    const cleanup = (): void => {
      this.inFlight.delete(promise);
    };
    promise.then(cleanup, cleanup);
    return promise;
  }

  private notifyQuotaUpdated(): void {
    if (this.closed || this.onQuotaUpdated === undefined) return;
    try {
      this.onQuotaUpdated();
    } catch (error) {
      this.logger.warn("onQuotaUpdated callback failed", { error });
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
    if (this.closed) return;
    const event: ShellEvent = { type: "provider.upserted", entry };
    this.unitOfWork.run((tx) => {
      tx.appendEvent("shell", event);
    });
    this.lastEmittedAt.set(entry.profile.id, Date.now());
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
