import {
  NotFoundError,
  ProviderProfileSchema,
  ValidationError,
  type ProviderAdapter,
  type ProviderCapabilities,
  type ProviderProfile,
  type ProviderStatus,
  type ShellEvent,
  type UsageSnapshot,
} from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { recordingLogger } from "@tests/support/loggers.js";
import { createStreamRig, RecordingSink, type StreamRig } from "@tests/support/streams.js";

import {
  PROVIDER_CLOSE_GRACE_MS,
  PROVIDER_PROFILES_KEY,
  PROVIDER_STATUSES_KEY,
  ProviderRegistry,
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
      enabled: true,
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
    expect(events).toHaveLength(2);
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
    expect(events.map((event) => event.type)).toEqual(["provider.upserted", "provider.removed"]);
    expect(
      rig.store
        .getValue(PROVIDER_PROFILES_KEY, z.array(ProviderProfileSchema))
        ?.some((item) => item.id === "claude"),
    ).toBe(false);
    await registry.close();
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

    // custom-disabled (disabled) and replay (kind === "replay") were never polled.
    expect(calls).toEqual(["claude", "codex", "agy", "opencode", "qwen", "hermes"]);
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

    // Enabled profiles were probed; disabled custom-disabled was not.
    expect(probed.sort()).toEqual([
      "agy",
      "claude",
      "codex",
      "hermes",
      "opencode",
      "qwen",
      "replay",
    ]);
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

  it("forgets the stored status of a profile that is removed or whose binary changes", async () => {
    const first = new ProviderRegistry({
      store: rig.store,
      unitOfWork: rig.unitOfWork,
      adapterFactory: (profile) => createFakeAdapter(profile),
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
    expect(second.getEntry("claude")?.status).toBeNull();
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
});
