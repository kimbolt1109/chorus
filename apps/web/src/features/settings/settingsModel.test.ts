import { DEFAULT_PREFERENCES, type ProviderEntry } from "@chorus/core";
import { describe, expect, it } from "vitest";

import {
  formatReset,
  offeredModes,
  preferencesPatch,
  providerHealth,
  routingQuotaWarnings,
  validateIntInRange,
  vendorSummary,
  withProfilePatch,
} from "./settingsModel";

function anEntry(patch: Partial<ProviderEntry> = {}): ProviderEntry {
  return {
    profile: {
      id: "claude",
      kind: "claude",
      label: "Claude",
      binaryPath: null,
      enabled: true,
      lean: false,
      maxConcurrentSessions: 2,
    },
    capabilities: {
      permissionModes: ["plan", "ask", "full"],
      supportsInterrupt: true,
      supportsResume: true,
      supportsFork: false,
      supportsSteer: false,
      supportsModelSwitch: true,
      supportsModeSwitch: true,
      supportsApprovals: true,
      supportsQuestions: true,
      supportsSystemPromptAppend: true,
      supportsMcpInjection: true,
      supportsImages: true,
      streamsCommandOutput: true,
      hasBackgroundWork: false,
      reportsQuota: true,
    },
    status: null,
    quota: null,
    ...patch,
  };
}

describe("formatReset", () => {
  const now = Date.parse("2026-12-06T12:00:00.000Z");

  it("formats minutes, hours and days ahead", () => {
    expect(formatReset("2026-12-06T12:20:00.000Z", now)).toBe("in 20m");
    expect(formatReset("2026-12-06T13:48:00.000Z", now)).toBe("in 1h 48m");
    expect(formatReset("2026-12-06T15:00:00.000Z", now)).toBe("in 3h");
    expect(formatReset("2026-12-09T12:00:00.000Z", now)).toBe("in 3d");
  });

  it("reads a past or missing reset sensibly", () => {
    expect(formatReset("2026-12-06T11:00:00.000Z", now)).toBe("now");
    expect(formatReset(null, now)).toBeNull();
    expect(formatReset("not a time", now)).toBeNull();
  });
});

describe("providerHealth", () => {
  it("puts the blocking problem first", () => {
    const status = anEntry().status;
    expect(providerHealth(status).label).toBe("Not checked yet");
    expect(
      providerHealth({
        profileId: "p",
        installed: false,
        version: null,
        signedIn: "unknown",
        binaryPath: null,
        models: [],
        warnings: [],
        checkedAt: "",
      }).label,
    ).toBe("Not installed");
    expect(
      providerHealth({
        profileId: "p",
        installed: true,
        version: "1.0",
        signedIn: "no",
        binaryPath: null,
        models: [],
        warnings: [],
        checkedAt: "",
      }).tone,
    ).toBe("danger");
    expect(
      providerHealth({
        profileId: "p",
        installed: true,
        version: "1.0",
        signedIn: "yes",
        binaryPath: null,
        models: [],
        warnings: [],
        checkedAt: "",
      }).tone,
    ).toBe("success");
  });
});

describe("vendorSummary", () => {
  const status = (
    groups: Array<{ id: string; label: string; connected: boolean }> | undefined,
  ) => ({
    profileId: "opencode",
    installed: true,
    version: "2.4.6",
    signedIn: "yes" as const,
    binaryPath: null,
    models: [],
    warnings: [],
    checkedAt: "",
    ...(groups === undefined ? {} : { groups }),
  });

  it("counts connected vendors out of all vendors", () => {
    expect(
      vendorSummary(
        status([
          { id: "opencode", label: "OpenCode", connected: true },
          { id: "openrouter", label: "OpenRouter", connected: true },
          { id: "deeprelay", label: "Deeprelay", connected: false },
        ]),
      ),
    ).toEqual({ connected: 2, total: 3, label: "2 of 3 vendors connected" });
  });

  it("uses the singular for one vendor", () => {
    expect(vendorSummary(status([{ id: "zai", label: "Z.AI", connected: false }]))?.label).toBe(
      "0 of 1 vendor connected",
    );
  });

  it("has nothing to say for a CLI with no vendor groups, or before a first check", () => {
    expect(vendorSummary(status(undefined))).toBeNull();
    expect(vendorSummary(status([]))).toBeNull();
    expect(vendorSummary(null)).toBeNull();
  });

  it("leaves the health chip at Ready when sign-in is read as yes", () => {
    expect(
      providerHealth(status([{ id: "opencode", label: "OpenCode", connected: true }])).label,
    ).toBe("Ready");
  });
});

describe("offeredModes", () => {
  it("offers only the modes the provider enforces", () => {
    expect(offeredModes(anEntry())).toEqual(["plan", "ask", "full"]);
  });
});

describe("preferencesPatch", () => {
  it("passes scalars through and drops undefined", () => {
    const patch = preferencesPatch(DEFAULT_PREFERENCES, {
      theme: "dark",
      sendKey: undefined,
    });

    expect(patch).toEqual({ theme: "dark" });
  });

  it("merges a remote edit instead of replacing the rest of it", () => {
    const current = {
      ...DEFAULT_PREFERENCES,
      remote: { enabled: true, host: "192.168.1.4", port: 4317 },
    };
    const patch = preferencesPatch(current, { remote: { ...current.remote, enabled: false } });

    expect(patch.remote).toEqual({ enabled: false, host: "192.168.1.4", port: 4317 });
  });

  it("keeps the whole team defaults object when it is replaced", () => {
    const teamDefaults = {
      conductor: { profileId: "claude", model: "opus-5.5" },
      routing: {
        easy: [{ profileId: "claude", model: "opus-5.5" }],
        medium: [{ profileId: "claude", model: "opus-5.5" }],
        hard: [{ profileId: "claude", model: "opus-5.5" }],
        hardest: [{ profileId: "claude", model: "opus-5.5" }],
        reviewers: [{ profileId: "claude", model: "opus-5.5" }],
        judges: [{ profileId: "claude", model: "opus-5.5" }],
      },
      maxParallel: 3,
      reviewersPerTask: 1,
      maxReviewRounds: 3,
      passScore: 80,
      requirePlanApproval: true,
      requireFinalApproval: true,
      checkCommand: null,
      usageCutoffPercent: 90,
    };
    const patch = preferencesPatch(DEFAULT_PREFERENCES, { teamDefaults });

    expect(patch.teamDefaults).toEqual(teamDefaults);
  });
});

describe("withProfilePatch", () => {
  it("keeps every untouched profile field", () => {
    const profile = anEntry().profile;
    const next = withProfilePatch(profile, { lean: true });

    expect(next).toEqual({ ...profile, lean: true });
    expect(profile.lean).toBe(false);
  });
});

describe("validateIntInRange and routingQuotaWarnings", () => {
  it("validates integer drafts against inclusive bounds without silent clamping", () => {
    expect(validateIntInRange("80", 0, 100, "Pass score")).toEqual({ ok: true, value: 80 });
    expect(validateIntInRange("", 0, 100, "Pass score").ok).toBe(false);
    expect(validateIntInRange("abc", 0, 100, "Pass score").ok).toBe(false);
    expect(validateIntInRange("101", 0, 100, "Pass score").ok).toBe(false);
    expect(validateIntInRange("0", 1, 65535, "Port").ok).toBe(false);
    expect(validateIntInRange("4317", 1, 65535, "Port")).toEqual({ ok: true, value: 4317 });
  });

  it("warns when an enabled provider is near or above the usage cutoff", () => {
    const entry = anEntry({
      quota: {
        profileId: "claude",
        windows: [{ id: "w", label: "5h window", usedPercent: 84, resetsAt: null, pool: null }],
        readAt: "2026-12-06T12:00:00.000Z",
        source: "cli-call",
      },
    });
    expect(routingQuotaWarnings([entry], 85)[0]).toContain("84%");
    expect(routingQuotaWarnings([entry], 80)[0]).toContain("skip it");
    expect(routingQuotaWarnings([entry], 95)).toEqual([]);
  });
});
