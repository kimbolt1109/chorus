import {
  NotFoundError,
  ProviderProfileSchema,
  ValidationError,
  type ProviderAdapter,
  type ProviderCapabilities,
  type ProviderProfile,
  type ProviderStatus,
  type QuotaWindow,
  type ShellEvent,
  type UsageSnapshot,
} from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { recordingLogger } from "@tests/support/loggers.js";
import { createStreamRig, RecordingSink, type StreamRig } from "@tests/support/streams.js";

import { defaultProviderProfiles } from "./defaultProfiles.js";
import {
  PROVIDER_CLOSE_GRACE_MS,
  PROVIDER_PROFILES_KEY,
  PROVIDER_STATUSES_KEY,
  ProviderRegistry,
  QUOTA_HEARTBEAT_MS,
} from "./providerRegistry.js";

const BASE_CAPABILITIES: ProviderCapabilities = {
  permissionModes: ["ask"],
  supportsInterrupt: true,
  supportsResume: true,
  supportsFork: false,
  supportsSteer: false,
  supportsModelSwitch: true,
  supportsModeSwitch: true,
  supportsApprovals: true,
  supportsQuestions: true,
  supportsSystemPromptAppend: true,
  supportsMcpInjection: false,
  supportsImages: false,
  streamsCommandOutput: true,
  hasBackgroundWork: false,
  reportsQuota: true,
};

function makeStatus(profileId: string, version = "1.0.0"): ProviderStatus {
  return {
    profileId,
    installed: true,
    version,
    signedIn: "yes",
    binaryPath: `/bin/${profileId}`,
    models: [],
    warnings: [],
    checkedAt: "2026-12-06T12:00:00.000Z",
  };
}

function makeQuota(
  profileId: string,
  usedPercent: number,
  source: "cli-call" | "live-event" = "cli-call",
): UsageSnapshot {
  return {
    profileId,
    windows: [{ id: "5h", label: "5-hour", usedPercent, resetsAt: null, pool: null }],
    readAt: "2026-12-06T12:00:00.000Z",
    source,
  };
}

interface StubControl {
  probe?: () => Promise<ProviderStatus>;
  readQuota?: () => Promise<UsageSnapshot | null>;
}

function createFakeAdapter(profile: ProviderProfile, control: StubControl = {}): ProviderAdapter {
  return {
    profile,
    capabilities: () => ({ ...BASE_CAPABILITIES }),
    probe: control.probe ?? (async () => makeStatus(profile.id)),
    readQuota: control.readQuota ?? (async () => makeQuota(profile.id, 25)),
    open: async () => {
      throw new Error("not used in registry unit test");
    },
  };
}

describe("ProviderRegistry", () => {
  let rig: StreamRig;

  beforeEach(() => {
    rig = createStreamRig();
  });

  afterEach(() => {
    vi.useRealTimers();
    rig.store.close();
  });

  it("seeds default profiles on first boot and persists them without re-seeding later", async () => {
    const created: string[] = [];
    const registry = new ProviderRegistry({
      store: rig.store,
      unitOfWork: rig.unitOfWork,
      adapterFactory: (profile) => {
        created.push(profile.id);
        return createFakeAdapter(profile);
      },
    });

    // Lazy: adapters are not created until accessed.
    expect(created).toEqual([]);

    const entries = registry.listEntries();
    const byId = new Map(entries.map((entry) => [entry.profile.id, entry.profile]));
    expect([...byId.keys()].sort()).toEqual([
      "agy",
      "claude",
      "codex",
      "hermes",
      "opencode",
      "qwen",
      "replay",
    ]);
    expect(byId.get("claude")).toMatchObject({
      kind: "claude",
      label: "Claude Code",
      enabled: true,
    });
    expect(byId.get("codex")).toMatchObject({ kind: "codex", label: "Codex", enabled: true });
    expect(byId.get("agy")).toMatchObject({
      kind: "acp",
      flavor: "agy",
      label: "Antigravity",
      enabled: true,
    });
    expect(byId.get("opencode")).toMatchObject({
      kind: "acp",
      flavor: "opencode",
      label: "OpenCode",
      enabled: true,
    });
    expect(byId.get("qwen")).toMatchObject({
      kind: "qwen",
      label: "Qwen Code",
      enabled: true,
    });
    expect(byId.get("hermes")).toMatchObject({
      kind: "hermes",
      label: "Hermes",
      enabled: false,
    });
    expect(byId.get("replay")).toMatchObject({
      kind: "replay",
      label: "Replay (dev)",
      enabled: true,
    });

    await registry.removeProfile("opencode");
    await registry.close();

    // Re-open against the same store: removed default stays removed.
    const reloaded = new ProviderRegistry({
      store: rig.store,
      unitOfWork: rig.unitOfWork,
      adapterFactory: (profile) => createFakeAdapter(profile),
    });
    expect(reloaded.getEntry("opencode")).toBeNull();
    expect(
      reloaded
        .listEntries()
        .map((entry) => entry.profile.id)
        .sort(),
    ).toEqual(["agy", "claude", "codex", "hermes", "qwen", "replay"]);
    await reloaded.close();
  });

  describe("Hermes, which used to be on in every profile list", () => {
    const registryOver = (profiles: ProviderProfile[] | null, installed: boolean | null) => {
      if (profiles !== null) {
        rig.store.transaction((tx) => {
          tx.setValue(PROVIDER_PROFILES_KEY, profiles);
          if (installed === null) return;
          tx.setValue(PROVIDER_STATUSES_KEY, {
            hermes: { ...makeStatus("hermes"), installed },
          });
        });
      }
      return new ProviderRegistry({
        store: rig.store,
        unitOfWork: rig.unitOfWork,
        adapterFactory: (profile) => createFakeAdapter(profile),
      });
    };
    const before = (change: Partial<ProviderProfile> = {}) =>
      defaultProviderProfiles().map((profile) =>
        profile.id === "hermes" ? { ...profile, enabled: true, ...change } : profile,
      );
    const isOn = (registry: ProviderRegistry) => registry.getEntry("hermes")!.profile.enabled;

    it.each([
      ["was never found", before(), false, false],
      ["was never looked for", before(), null, false],
      ["was found", before(), true, true],
      ["was given a path by the owner", before({ binaryPath: "D:/hermes.exe" }), false, true],
    ])("goes off or stays on when it %s", async (_case, profiles, installed, expected) => {
      const registry = registryOver(profiles, installed);
      expect(isOn(registry)).toBe(expected);
      expect(registry.listEntries().filter(({ profile }) => profile.enabled)).toHaveLength(
        expected ? 7 : 6,
      );
      await registry.close();
    });

    it("stays on once the owner switches it on, found or not", async () => {
      const first = registryOver(before(), false);
      await first.saveProfile({ ...first.getEntry("hermes")!.profile, enabled: true });
      await first.close();
      const second = registryOver(null, null);
      expect(isOn(second)).toBe(true);
      await second.close();
    });
  });

  it("probes a profile, caches status, and emits provider.upserted on shell", async () => {
    const registry = new ProviderRegistry({
      store: rig.store,
      unitOfWork: rig.unitOfWork,
      adapterFactory: (profile) =>
        createFakeAdapter(profile, { probe: async () => makeStatus(profile.id, "2.1.0") }),
    });
    const sink = new RecordingSink();
    rig.hub.subscribe("shell", null, sink);

    const entry = await registry.probe("claude");
    expect(entry.status?.version).toBe("2.1.0");
    expect(registry.getEntry("claude")?.status?.version).toBe("2.1.0");

    const events = sink.frames
      .filter((frame) => frame.kind === "event")
      .map((frame) => frame.event as ShellEvent);
    expect(events).toEqual([{ type: "provider.upserted", entry }]);

    await expect(registry.probe("missing")).rejects.toThrow(NotFoundError);
    await registry.close();
  });

  it("refreshes quota when non-null and preserves cached quota when adapter returns null", async () => {
    let nextQuota: UsageSnapshot | null = makeQuota("codex", 60);
    const registry = new ProviderRegistry({
      store: rig.store,
      unitOfWork: rig.unitOfWork,
      adapterFactory: (profile) => createFakeAdapter(profile, { readQuota: async () => nextQuota }),
    });
    const sink = new RecordingSink();
    rig.hub.subscribe("shell", null, sink);

    const first = await registry.refreshQuota("codex");
    expect(first.quota?.windows[0]?.usedPercent).toBe(60);

    nextQuota = null;
    const second = await registry.refreshQuota("codex");
    expect(second.quota?.windows[0]?.usedPercent).toBe(60);

    const events = sink.frames
      .filter((frame) => frame.kind === "event")
      .map((frame) => frame.event as ShellEvent);
    expect(events).toHaveLength(1);
    expect(events[0]?.type).toBe("provider.upserted");
    await registry.close();
  });

  it("validates and saves profiles, replaces stale adapter instances, and removes profiles", async () => {
    let buildCount = 0;
    const registry = new ProviderRegistry({
      store: rig.store,
      unitOfWork: rig.unitOfWork,
      adapterFactory: (profile) => {
        buildCount += 1;
        return createFakeAdapter(profile);
      },
    });
    const sink = new RecordingSink();
    rig.hub.subscribe("shell", null, sink);

    const firstAdapter = registry.getAdapter("claude");
    expect(buildCount).toBe(1);

    const updatedProfile: ProviderProfile = {
      id: "claude",
      kind: "claude",
      label: "Claude Max",
      binaryPath: "C:/bin/claude.exe",
      enabled: true,
      lean: true,
      maxConcurrentSessions: 4,
    };
    const saved = await registry.saveProfile(updatedProfile);
    expect(saved.profile.label).toBe("Claude Max");
    expect(registry.getAdapter("claude")).not.toBe(firstAdapter);
    expect(buildCount).toBe(2);
    await vi.waitFor(() => expect(registry.getEntry("claude")?.status).not.toBeNull());

    // Invalid profile is rejected with ValidationError.
    await expect(registry.saveProfile({ ...updatedProfile, id: "" })).rejects.toThrow(
      ValidationError,
    );

    const removed = await registry.removeProfile("claude");
    expect(removed).toEqual({ ok: true });
    expect(registry.getEntry("claude")).toBeNull();
    await expect(registry.removeProfile("claude")).rejects.toThrow(NotFoundError);

    const events = sink.frames
      .filter((frame) => frame.kind === "event")
      .map((frame) => frame.event as ShellEvent);
    expect(events.map((event) => event.type)).toEqual([
      "provider.upserted",
      "provider.upserted",
      "provider.removed",
    ]);
    expect(
      rig.store
        .getValue(PROVIDER_PROFILES_KEY, z.array(ProviderProfileSchema))
        ?.some((item) => item.id === "claude"),
    ).toBe(false);
    await registry.close();
  });

  it("checks a tool as soon as it is switched on, so its models arrive without pressing Check", async () => {
    const probed: string[] = [];
    const registry = new ProviderRegistry({
      store: rig.store,
      unitOfWork: rig.unitOfWork,
      adapterFactory: (profile) =>
        createFakeAdapter(profile, {
          probe: async () => {
            probed.push(profile.id);
            return {
              ...makeStatus(profile.id),
              models: [
                { id: "opencode-go/muse-ember", label: "muse-ember", efforts: [], quotaPool: null },
              ],
            };
          },
        }),
    });
    const opencode = registry.getEntry("opencode")?.profile;
    if (opencode === undefined) throw new Error("OpenCode is a default profile");

    await registry.saveProfile({ ...opencode, enabled: false });
    await registry.saveProfile({ ...opencode, enabled: false, maxConcurrentSessions: 6 });
    expect(probed).toEqual([]);

    await registry.saveProfile({ ...opencode, enabled: true, maxConcurrentSessions: 6 });
    await vi.waitFor(() =>
      expect(registry.getEntry("opencode")?.status?.models.map((model) => model.id)).toEqual([
        "opencode-go/muse-ember",
      ]),
    );

    await registry.saveProfile({ ...opencode, enabled: true, label: "OpenCode at work" });
    await registry.close();
    expect(probed).toEqual(["opencode"]);
  });

  it("checks a tool added switched on, and leaves one added switched off alone", async () => {
    const probed: string[] = [];
    const registry = new ProviderRegistry({
      store: rig.store,
      unitOfWork: rig.unitOfWork,
      adapterFactory: (profile) =>
        createFakeAdapter(profile, {
          probe: async () => {
            probed.push(profile.id);
            return makeStatus(profile.id);
          },
        }),
    });
    const added = (id: string, enabled: boolean): ProviderProfile => ({
      id,
      kind: "acp",
      flavor: "generic",
      label: id,
      binaryPath: null,
      enabled,
      lean: false,
      maxConcurrentSessions: 2,
    });

    await registry.saveProfile(added("kimi", false));
    await registry.saveProfile(added("goose", true));
    await vi.waitFor(() => expect(registry.getEntry("goose")?.status).not.toBeNull());
    await registry.close();
    expect(probed).toEqual(["goose"]);
  });

  it("records live quota events and emits provider.upserted", async () => {
    const registry = new ProviderRegistry({
      store: rig.store,
      unitOfWork: rig.unitOfWork,
      adapterFactory: (profile) => createFakeAdapter(profile),
    });
    const sink = new RecordingSink();
    rig.hub.subscribe("shell", null, sink);

    const live = makeQuota("agy", 82, "live-event");
    registry.recordLiveQuota("agy", live);
    expect(registry.getEntry("agy")?.quota).toEqual(live);

    // Unknown profiles are ignored safely.
    registry.recordLiveQuota("ghost", live);

    const events = sink.frames
      .filter((frame) => frame.kind === "event")
      .map((frame) => frame.event as ShellEvent);
    expect(events).toHaveLength(1);
    expect(events[0]).toEqual({
      type: "provider.upserted",
      entry: registry.getEntry("agy"),
    });
    await registry.close();
  });

  it("polls enabled non-replay profiles without overlapping, logs errors, and stops on close", async () => {
    vi.useFakeTimers();
    const { logger, entries: logs } = recordingLogger();
    const calls: string[] = [];
    let releaseClaude: (() => void) | null = null;

    const registry = new ProviderRegistry({
      store: rig.store,
      unitOfWork: rig.unitOfWork,
      logger,
      adapterFactory: (profile) =>
        createFakeAdapter(profile, {
          readQuota: async () => {
            calls.push(profile.id);
            if (profile.id === "claude") {
              await new Promise<void>((resolve) => {
                releaseClaude = resolve;
              });
              return makeQuota("claude", 40);
            }
            if (profile.id === "codex") {
              throw new Error("codex quota timed out");
            }
            return makeQuota(profile.id, 10);
          },
        }),
    });

    await registry.saveProfile({
      id: "custom-disabled",
      kind: "tui",
      label: "Disabled TUI",
      binaryPath: null,
      enabled: false,
      lean: false,
      maxConcurrentSessions: 2,
    });

    registry.startPolling(1000);

    // First tick starts polling claude and stalls on releaseClaude.
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toEqual(["claude"]);

    // Second tick fires while first poll is still in-flight -> must not overlap.
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toEqual(["claude"]);

    // Release claude so the rest of the enabled non-replay profiles run (codex errors, others succeed).
    const release = releaseClaude as (() => void) | null;
    if (release !== null) release();
    await vi.advanceTimersByTimeAsync(0);

    // hermes and custom-disabled (disabled) and replay (kind === "replay") were never polled.
    expect(calls).toEqual(["claude", "codex", "agy", "opencode", "qwen"]);
    expect(
      logs.some((entry) => entry.level === "warn" && entry.fields?.profileId === "codex"),
    ).toBe(true);
    expect(registry.getEntry("agy")?.quota?.windows[0]?.usedPercent).toBe(10);

    await registry.close();
    calls.length = 0;
    await vi.advanceTimersByTimeAsync(5000);
    expect(calls).toEqual([]);
  });

  it("invokes onQuotaUpdated on refreshQuota (when non-null) and recordLiveQuota", async () => {
    const onQuotaUpdated = vi.fn();
    let nextQuota: UsageSnapshot | null = makeQuota("claude", 45);
    const registry = new ProviderRegistry({
      store: rig.store,
      unitOfWork: rig.unitOfWork,
      onQuotaUpdated,
      adapterFactory: (profile) => createFakeAdapter(profile, { readQuota: async () => nextQuota }),
    });

    await registry.refreshQuota("claude");
    expect(onQuotaUpdated).toHaveBeenCalledTimes(1);

    nextQuota = null;
    await registry.refreshQuota("claude");
    expect(onQuotaUpdated).toHaveBeenCalledTimes(1);

    registry.recordLiveQuota("claude", makeQuota("claude", 55, "live-event"));
    expect(onQuotaUpdated).toHaveBeenCalledTimes(2);

    await registry.close();
  });

  it("probes enabled profiles in background, logs errors, and awaits in-flight work during close without touching SQLite after close", async () => {
    const { logger, entries: logs } = recordingLogger();
    const probed: string[] = [];
    let releaseClaude: (() => void) | null = null;

    const registry = new ProviderRegistry({
      store: rig.store,
      unitOfWork: rig.unitOfWork,
      logger,
      adapterFactory: (profile) =>
        createFakeAdapter(profile, {
          probe: async () => {
            probed.push(profile.id);
            if (profile.id === "claude") {
              await new Promise<void>((resolve) => {
                releaseClaude = resolve;
              });
              return makeStatus(profile.id, "2.0.0");
            }
            if (profile.id === "codex") {
              throw new Error("codex missing");
            }
            return makeStatus(profile.id, "1.0.0");
          },
        }),
    });

    await registry.saveProfile({
      id: "custom-disabled",
      kind: "tui",
      label: "Disabled TUI",
      binaryPath: null,
      enabled: false,
      lean: false,
      maxConcurrentSessions: 2,
    });

    registry.probeEnabledInBackground();
    await new Promise((resolve) => setTimeout(resolve, 10));

    // Enabled profiles were probed; Hermes, off by default, and custom-disabled were not.
    expect(probed.sort()).toEqual(["agy", "claude", "codex", "opencode", "qwen", "replay"]);
    expect(registry.getEntry("replay")?.status?.version).toBe("1.0.0");
    expect(
      logs.some((entry) => entry.level === "warn" && entry.fields?.profileId === "codex"),
    ).toBe(true);

    // close() must wait for claude's in-flight probe and skip writing to SQLite once closed.
    let closeSettled = false;
    const closing = registry.close().then(() => {
      closeSettled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(closeSettled).toBe(false);

    const release = releaseClaude as (() => void) | null;
    release?.();
    await closing;
    expect(closeSettled).toBe(true);
    expect(registry.getEntry("claude")?.status).toBeNull();
  });

  it("shows the last known status at once after a restart, then replaces it with the next probe", async () => {
    const first = new ProviderRegistry({
      store: rig.store,
      unitOfWork: rig.unitOfWork,
      adapterFactory: (profile) => createFakeAdapter(profile),
    });
    await first.probe("claude");
    await first.close();

    let answer: (status: ProviderStatus) => void = () => undefined;
    const second = new ProviderRegistry({
      store: rig.store,
      unitOfWork: rig.unitOfWork,
      adapterFactory: (profile) =>
        createFakeAdapter(profile, {
          probe: () =>
            new Promise<ProviderStatus>((resolve) => {
              answer = resolve;
            }),
        }),
    });

    expect(second.getEntry("claude")?.status?.version).toBe("1.0.0");
    expect(second.getEntry("codex")?.status).toBeNull();

    const probing = second.probe("claude");
    answer(makeStatus("claude", "2.0.0"));
    await probing;
    expect(second.getEntry("claude")?.status?.version).toBe("2.0.0");
    await second.close();
  });

  it("keeps only the new binary's status when a binary changes, and forgets a removed profile's", async () => {
    const first = new ProviderRegistry({
      store: rig.store,
      unitOfWork: rig.unitOfWork,
      adapterFactory: (profile) =>
        createFakeAdapter(profile, {
          probe: async () => ({
            ...makeStatus(profile.id),
            binaryPath: profile.binaryPath ?? `/bin/${profile.id}`,
          }),
        }),
    });
    await first.probe("claude");
    await first.probe("codex");
    const claude = first.getEntry("claude")?.profile;
    if (claude === undefined) throw new Error("the claude profile is missing");
    await first.saveProfile({ ...claude, binaryPath: "/elsewhere/claude" });
    await first.removeProfile("codex");
    await first.close();

    const second = new ProviderRegistry({
      store: rig.store,
      unitOfWork: rig.unitOfWork,
      adapterFactory: (profile) => createFakeAdapter(profile),
    });
    expect(second.getEntry("claude")?.status?.binaryPath).toBe("/elsewhere/claude");
    expect(second.getEntry("codex")).toBeNull();
    await second.close();
  });

  it("starts without a status when the stored ones cannot be read", async () => {
    rig.store.transaction((tx) => {
      tx.setValue(PROVIDER_STATUSES_KEY, { claude: { nonsense: true } });
    });
    const { logger, entries: logs } = recordingLogger();
    const registry = new ProviderRegistry({
      store: rig.store,
      unitOfWork: rig.unitOfWork,
      logger,
      adapterFactory: (profile) => createFakeAdapter(profile),
    });

    expect(registry.getEntry("claude")?.status).toBeNull();
    expect(logs.some((entry) => entry.level === "warn")).toBe(true);
    await registry.close();
  });

  it("closes within the grace period even when a probe never answers", async () => {
    vi.useFakeTimers();
    const registry = new ProviderRegistry({
      store: rig.store,
      unitOfWork: rig.unitOfWork,
      adapterFactory: (profile) =>
        createFakeAdapter(profile, { probe: () => new Promise<ProviderStatus>(() => undefined) }),
    });
    void registry.probe("claude").catch(() => undefined);

    let closed = false;
    const closing = registry.close().then(() => {
      closed = true;
    });
    await vi.advanceTimersByTimeAsync(PROVIDER_CLOSE_GRACE_MS - 1);
    expect(closed).toBe(false);
    await vi.advanceTimersByTimeAsync(2);
    await closing;

    expect(closed).toBe(true);
    expect(registry.getEntry("claude")?.status).toBeNull();
  });

  describe("sending a tool's quota only when it changed", () => {
    function openRegistry(
      readQuota: () => Promise<UsageSnapshot | null>,
      onQuotaUpdated: () => void = () => undefined,
    ): { registry: ProviderRegistry; sink: RecordingSink } {
      const registry = new ProviderRegistry({
        store: rig.store,
        unitOfWork: rig.unitOfWork,
        onQuotaUpdated,
        adapterFactory: (profile) => createFakeAdapter(profile, { readQuota }),
      });
      const sink = new RecordingSink();
      rig.hub.subscribe("shell", null, sink);
      return { registry, sink };
    }

    function upsertedEvents(sink: RecordingSink): ShellEvent[] {
      return sink.frames
        .filter((frame) => frame.kind === "event")
        .map((frame) => frame.event as ShellEvent)
        .filter((event) => event.type === "provider.upserted");
    }

    const WEEKLY: QuotaWindow = {
      id: "weekly",
      label: "Weekly",
      usedPercent: 25,
      resetsAt: "2026-12-14T00:00:00.000Z",
      pool: null,
    };
    const FIVE_HOUR: QuotaWindow = {
      id: "5h",
      label: "5-hour",
      usedPercent: 10,
      resetsAt: null,
      pool: null,
    };

    function snapshot(
      windows: QuotaWindow[],
      readAt = "2026-12-10T10:00:00.000Z",
      source: UsageSnapshot["source"] = "cli-call",
    ): UsageSnapshot {
      return { profileId: "codex", windows, readAt, source };
    }

    it("appends one provider.upserted for three quota reads with the same windows", async () => {
      const onQuotaUpdated = vi.fn();
      let reads = 0;
      const { registry, sink } = openRegistry(async () => {
        reads += 1;
        return snapshot([WEEKLY], `2026-12-10T10:0${reads}:00.000Z`);
      }, onQuotaUpdated);

      await registry.refreshQuota("codex");
      await registry.refreshQuota("codex");
      const third = await registry.refreshQuota("codex");

      expect(upsertedEvents(sink)).toHaveLength(1);
      expect(onQuotaUpdated).toHaveBeenCalledTimes(1);
      expect(third.quota?.windows[0]?.usedPercent).toBe(25);
      expect(registry.getEntry("codex")?.quota?.readAt).toBe("2026-12-10T10:03:00.000Z");
      await registry.close();
    });

    it("appends another provider.upserted when a used percentage changes", async () => {
      let usedPercent = 25;
      const { registry, sink } = openRegistry(async () => snapshot([{ ...WEEKLY, usedPercent }]));

      await registry.refreshQuota("codex");
      await registry.refreshQuota("codex");
      usedPercent = 40;
      await registry.refreshQuota("codex");
      await registry.refreshQuota("codex");

      const events = upsertedEvents(sink);
      expect(events).toHaveLength(2);
      const last = events[1];
      expect(last?.type === "provider.upserted" && last.entry.quota?.windows[0]?.usedPercent).toBe(
        40,
      );
      await registry.close();
    });

    it.each([
      ["id", { id: "week" }],
      ["label", { label: "Weekly limit" }],
      ["resetsAt", { resetsAt: "2026-12-15T00:00:00.000Z" }],
      ["pool", { pool: "gemini" }],
    ] as const)(
      "appends another provider.upserted when a window's %s changes",
      async (_, change) => {
        let current: QuotaWindow = WEEKLY;
        const { registry, sink } = openRegistry(async () => snapshot([current]));

        await registry.refreshQuota("codex");
        current = { ...WEEKLY, ...change };
        await registry.refreshQuota("codex");

        expect(upsertedEvents(sink)).toHaveLength(2);
        await registry.close();
      },
    );

    it("stays quiet while an unstarted window's reset time rolls forward with every read", async () => {
      let reads = 0;
      const { registry, sink } = openRegistry(async () => {
        reads += 1;
        const resetsAt = new Date(Date.UTC(2026, 11, 10, 15, reads)).toISOString();
        return snapshot([{ ...FIVE_HOUR, usedPercent: 0, resetsAt }]);
      });

      await registry.refreshQuota("codex");
      await registry.refreshQuota("codex");
      await registry.refreshQuota("codex");

      expect(upsertedEvents(sink)).toHaveLength(1);
      await registry.close();
    });

    it("stays quiet when a started window's reset time differs by less than a minute", async () => {
      const resets = [
        "2026-12-14T00:00:00.436Z",
        "2026-12-14T00:00:00.478Z",
        "2026-12-14T00:00:00.101Z",
      ];
      let reads = 0;
      const { registry, sink } = openRegistry(async () => {
        const resetsAt = resets[reads++] ?? null;
        return snapshot([{ ...WEEKLY, resetsAt }]);
      });

      await registry.refreshQuota("codex");
      await registry.refreshQuota("codex");
      await registry.refreshQuota("codex");

      expect(upsertedEvents(sink)).toHaveLength(1);
      await registry.close();
    });

    it("appends another provider.upserted once a started window's reset time moves a minute", async () => {
      const resets = ["2026-12-14T00:00:00.000Z", "2026-12-14T00:01:00.000Z"];
      let reads = 0;
      const { registry, sink } = openRegistry(async () => {
        const resetsAt = resets[reads++] ?? null;
        return snapshot([{ ...WEEKLY, resetsAt }]);
      });

      await registry.refreshQuota("codex");
      await registry.refreshQuota("codex");

      expect(upsertedEvents(sink)).toHaveLength(2);
      await registry.close();
    });

    it("appends another provider.upserted when a window is added or dropped", async () => {
      let windows: QuotaWindow[] = [WEEKLY];
      const { registry, sink } = openRegistry(async () => snapshot(windows));

      await registry.refreshQuota("codex");
      windows = [WEEKLY, FIVE_HOUR];
      await registry.refreshQuota("codex");
      windows = [FIVE_HOUR];
      await registry.refreshQuota("codex");

      expect(upsertedEvents(sink)).toHaveLength(3);
      await registry.close();
    });

    it("ignores readAt, source and the order of the windows", async () => {
      const reads = [
        snapshot([WEEKLY, FIVE_HOUR], "2026-12-10T10:00:00.000Z", "cli-call"),
        snapshot([FIVE_HOUR, WEEKLY], "2026-12-10T10:01:00.000Z", "live-event"),
      ];
      const { registry, sink } = openRegistry(async () => reads.shift() ?? null);

      await registry.refreshQuota("codex");
      await registry.refreshQuota("codex");

      expect(upsertedEvents(sink)).toHaveLength(1);
      await registry.close();
    });

    it("appends nothing when readQuota returns null and keeps the last quota", async () => {
      const onQuotaUpdated = vi.fn();
      let next: UsageSnapshot | null = null;
      const { registry, sink } = openRegistry(async () => next, onQuotaUpdated);

      const nothingYet = await registry.refreshQuota("codex");
      expect(nothingYet.quota).toBeNull();
      expect(upsertedEvents(sink)).toHaveLength(0);
      expect(onQuotaUpdated).not.toHaveBeenCalled();

      next = snapshot([WEEKLY]);
      await registry.refreshQuota("codex");
      next = null;
      const kept = await registry.refreshQuota("codex");

      expect(upsertedEvents(sink)).toHaveLength(1);
      expect(onQuotaUpdated).toHaveBeenCalledTimes(1);
      expect(kept.quota?.windows).toEqual([WEEKLY]);
      await registry.close();
    });

    it("appends nothing when readQuota throws and keeps the last quota", async () => {
      let failing = false;
      const { registry, sink } = openRegistry(async () => {
        if (failing) throw new Error("quota read timed out");
        return snapshot([WEEKLY]);
      });

      await registry.refreshQuota("codex");
      failing = true;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        await expect(registry.refreshQuota("codex")).rejects.toThrow("quota read timed out");
      }

      expect(upsertedEvents(sink)).toHaveLength(1);
      expect(registry.getEntry("codex")?.quota?.windows).toEqual([WEEKLY]);
      await registry.close();
    });

    it("appends one provider.upserted when a tool keeps reporting no windows", async () => {
      const { registry, sink } = openRegistry(async () => snapshot([]));

      await registry.refreshQuota("codex");
      await registry.refreshQuota("codex");
      await registry.refreshQuota("codex");

      expect(upsertedEvents(sink)).toHaveLength(1);
      await registry.close();
    });

    it("appends an unchanged quota again once the heartbeat has passed", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-12-10T10:00:00.000Z"));
      const onQuotaUpdated = vi.fn();
      const { registry, sink } = openRegistry(async () => snapshot([WEEKLY]), onQuotaUpdated);

      await registry.refreshQuota("codex");
      expect(upsertedEvents(sink)).toHaveLength(1);

      await vi.advanceTimersByTimeAsync(QUOTA_HEARTBEAT_MS - 1);
      await registry.refreshQuota("codex");
      expect(upsertedEvents(sink)).toHaveLength(1);

      await vi.advanceTimersByTimeAsync(1);
      await registry.refreshQuota("codex");
      expect(upsertedEvents(sink)).toHaveLength(2);
      expect(onQuotaUpdated).toHaveBeenCalledTimes(2);

      await registry.refreshQuota("codex");
      expect(upsertedEvents(sink)).toHaveLength(2);

      await vi.advanceTimersByTimeAsync(QUOTA_HEARTBEAT_MS);
      registry.recordLiveQuota(
        "codex",
        snapshot([WEEKLY], "2026-12-10T10:20:00.000Z", "live-event"),
      );
      expect(upsertedEvents(sink)).toHaveLength(3);
      await registry.close();
    });

    it("appends one provider.upserted for two live quota events with the same windows", () => {
      const onQuotaUpdated = vi.fn();
      const { registry, sink } = openRegistry(async () => null, onQuotaUpdated);

      registry.recordLiveQuota(
        "codex",
        snapshot([WEEKLY], "2026-12-10T10:00:00.000Z", "live-event"),
      );
      registry.recordLiveQuota(
        "codex",
        snapshot([WEEKLY], "2026-12-10T10:00:05.000Z", "live-event"),
      );
      expect(upsertedEvents(sink)).toHaveLength(1);
      expect(onQuotaUpdated).toHaveBeenCalledTimes(1);
      expect(registry.getEntry("codex")?.quota?.readAt).toBe("2026-12-10T10:00:05.000Z");

      registry.recordLiveQuota(
        "codex",
        snapshot([{ ...WEEKLY, usedPercent: 30 }], "2026-12-10T10:00:10.000Z", "live-event"),
      );
      expect(upsertedEvents(sink)).toHaveLength(2);
      expect(onQuotaUpdated).toHaveBeenCalledTimes(2);
    });

    it("treats a live event with the same windows as a polled read as unchanged", async () => {
      const { registry, sink } = openRegistry(async () => snapshot([WEEKLY]));

      await registry.refreshQuota("codex");
      registry.recordLiveQuota(
        "codex",
        snapshot([WEEKLY], "2026-12-10T10:00:05.000Z", "live-event"),
      );

      expect(upsertedEvents(sink)).toHaveLength(1);
      await registry.close();
    });

    it("appends one event per tool over five polls with unchanged quotas", async () => {
      vi.useFakeTimers();
      const registry = new ProviderRegistry({
        store: rig.store,
        unitOfWork: rig.unitOfWork,
        adapterFactory: (profile) =>
          createFakeAdapter(profile, { readQuota: async () => makeQuota(profile.id, 25) }),
      });
      const sink = new RecordingSink();
      rig.hub.subscribe("shell", null, sink);
      registry.startPolling(1000);

      await vi.advanceTimersByTimeAsync(5000);

      const tools = upsertedEvents(sink).map((event) =>
        event.type === "provider.upserted" ? event.entry.profile.id : "",
      );
      expect(tools.sort()).toEqual(["agy", "claude", "codex", "opencode", "qwen"]);
      await registry.close();
    });
  });

  describe("reading a quota only when it can have changed", () => {
    const START = Date.parse("2026-12-10T10:00:00.000Z");

    /** A registry with only Codex left, so poll ticks count one tool's reads. */
    async function singleToolRegistry(
      readQuota: () => Promise<UsageSnapshot | null>,
    ): Promise<ProviderRegistry> {
      const registry = new ProviderRegistry({
        store: rig.store,
        unitOfWork: rig.unitOfWork,
        adapterFactory: (profile) => createFakeAdapter(profile, { readQuota }),
      });
      for (const id of ["agy", "claude", "hermes", "opencode", "qwen", "replay"]) {
        await registry.removeProfile(id);
      }
      return registry;
    }

    function liveSnapshot(atMs: number, resetsAt: string | null = null): UsageSnapshot {
      return {
        profileId: "codex",
        windows: [{ id: "weekly", label: "Weekly", usedPercent: 10, resetsAt, pool: null }],
        readAt: new Date(atMs).toISOString(),
        source: "live-event",
      };
    }

    it("reads on the first tick, then not again for ten minutes of ticks", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(START);
      let calls = 0;
      const registry = await singleToolRegistry(async () => {
        calls += 1;
        return liveSnapshot(Date.now());
      });
      registry.startPolling(60_000);

      await vi.advanceTimersByTimeAsync(60_000);
      expect(calls).toBe(1);
      await vi.advanceTimersByTimeAsync(9 * 60_000);
      expect(calls).toBe(1);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(calls).toBe(2);
      await registry.close();
    });

    it("reads on the next tick after a turn settles past the slack, and ignores an empty id", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(START);
      let calls = 0;
      const registry = await singleToolRegistry(async () => {
        calls += 1;
        return liveSnapshot(Date.now());
      });
      registry.startPolling(60_000);

      await vi.advanceTimersByTimeAsync(60_000);
      expect(calls).toBe(1);
      registry.noteTurnSettled("");
      await vi.advanceTimersByTimeAsync(31_000);
      registry.noteTurnSettled("codex");
      await vi.advanceTimersByTimeAsync(29_000);
      expect(calls).toBe(2);
      await registry.close();
    });

    it("does not re-read when a live quota and a settled turn fall within the slack", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(START);
      let calls = 0;
      const registry = await singleToolRegistry(async () => {
        calls += 1;
        return liveSnapshot(Date.now());
      });
      registry.startPolling(60_000);

      await vi.advanceTimersByTimeAsync(60_000);
      expect(calls).toBe(1);
      await vi.advanceTimersByTimeAsync(10_000);
      registry.recordLiveQuota("codex", liveSnapshot(Date.now()));
      await vi.advanceTimersByTimeAsync(10_000);
      registry.noteTurnSettled("codex");
      await vi.advanceTimersByTimeAsync(40_000);
      expect(calls).toBe(1);
      await registry.close();
    });

    it("reads on the next tick after a stored window's reset time passes", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(START);
      let calls = 0;
      const resetsAt = new Date(START + 150_000).toISOString();
      const registry = await singleToolRegistry(async () => {
        calls += 1;
        return liveSnapshot(Date.now(), resetsAt);
      });
      registry.startPolling(60_000);

      await vi.advanceTimersByTimeAsync(120_000);
      expect(calls).toBe(1);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(calls).toBe(2);
      await registry.close();
    });

    it("reads at once from refreshQuota, whatever the poll decided", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(START);
      let calls = 0;
      const registry = await singleToolRegistry(async () => {
        calls += 1;
        return liveSnapshot(Date.now());
      });
      registry.startPolling(60_000);

      await vi.advanceTimersByTimeAsync(60_000);
      expect(calls).toBe(1);
      await registry.refreshQuota("codex");
      expect(calls).toBe(2);
      await registry.close();
    });

    it("asks a tool that returns no quota again only after ten minutes", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(START);
      let calls = 0;
      const registry = await singleToolRegistry(async () => {
        calls += 1;
        return null;
      });
      registry.startPolling(60_000);

      await vi.advanceTimersByTimeAsync(60_000);
      expect(calls).toBe(1);
      await vi.advanceTimersByTimeAsync(9 * 60_000);
      expect(calls).toBe(1);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(calls).toBe(2);
      await registry.close();
    });
  });
});
