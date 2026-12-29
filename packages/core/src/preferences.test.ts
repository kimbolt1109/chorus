import { describe, expect, it } from "vitest";

import { DEFAULT_PREFERENCES, PreferencesPatchSchema, PreferencesSchema } from "./preferences.js";
import { RpcMethods } from "./protocol/rpc.js";

describe("PreferencesSchema", () => {
  it("decodes the eight-field preferences saved by older builds and fills every default", () => {
    const legacy = {
      theme: "light",
      streaming: "turn",
      sendKey: "mod-enter",
      defaultProfileId: null,
      defaultMode: "full",
      notifications: false,
      teamDefaults: null,
      remote: { enabled: false, host: "0.0.0.0", port: 4317 },
    };
    const decoded = PreferencesSchema.parse(legacy);
    expect(decoded.theme).toBe("light");
    expect(decoded.toolDisplay).toBe("all");
    expect(decoded.announcements).toBe("status");
    expect(decoded.windowTitlePrefix).toBe(true);
    expect(decoded.diffLayout).toBe("unified");
    expect(decoded.diffHideWhitespace).toBe(false);
    expect(decoded.colorblindDiff).toBe(false);
    expect(decoded.panelMotionMs).toBe(160);
    expect(decoded.autoSettleDays).toBe(7);
    expect(decoded.keepThreadsWithPr).toBe(true);
    expect(decoded.boringSidebar).toBe(false);
    expect(decoded.workingSection).toBe(false);
    expect(decoded.performanceProfile).toBe("balanced");
    expect(decoded.usageRetentionDays).toBe(92);
    expect(decoded.keybindings).toEqual({});
    expect(decoded.customPrices).toEqual({});
    expect(decoded.leanTeamAgents).toBe(true);
    expect(decoded.turnIdleMinutes).toBe(30);
    expect(decoded.commandIdleMinutes).toBe(120);
    expect(decoded.terminalJoin).toBe(false);
  });

  it("keeps the persisted keybindings, prices and new preference values", () => {
    const decoded = PreferencesSchema.parse({
      ...DEFAULT_PREFERENCES,
      keybindings: { "usage.open": null, "palette.open": "Mod+Shift+P" },
      customPrices: {
        "claude-opus": { inputPerMillion: 15, outputPerMillion: 75 },
      },
      toolDisplay: "zen",
      announcements: "everything",
      colorblindDiff: true,
      panelMotionMs: 0,
    });
    expect(decoded.keybindings["usage.open"]).toBeNull();
    expect(decoded.keybindings["palette.open"]).toBe("Mod+Shift+P");
    expect(decoded.customPrices["claude-opus"]?.outputPerMillion).toBe(75);
    expect(decoded.customPrices["claude-opus"]?.cachedInputPerMillion).toBe(0);
    expect(decoded.toolDisplay).toBe("zen");
    expect(decoded.announcements).toBe("everything");
    expect(decoded.colorblindDiff).toBe(true);
    expect(decoded.panelMotionMs).toBe(0);
  });

  it("keeps DEFAULT_PREFERENCES in sync with every schema default", () => {
    expect(PreferencesSchema.parse(DEFAULT_PREFERENCES)).toEqual(DEFAULT_PREFERENCES);
  });
});

describe("PreferencesPatchSchema", () => {
  it("parses a one-key patch to exactly that key, without filling other defaults", () => {
    expect(PreferencesPatchSchema.parse({ sendKey: "mod-enter" })).toEqual({
      sendKey: "mod-enter",
    });
    expect(PreferencesPatchSchema.parse({})).toEqual({});
    expect(PreferencesPatchSchema.parse({ leanTeamAgents: false })).toEqual({
      leanTeamAgents: false,
    });
  });

  it("keeps the preferences.update params to the keys the caller sent", () => {
    const parsed = RpcMethods["preferences.update"].params.parse({
      patch: { colorblindDiff: true },
    });
    expect(parsed).toEqual({ patch: { colorblindDiff: true } });
  });

  it("still validates the fields a patch carries", () => {
    expect(PreferencesPatchSchema.safeParse({ panelMotionMs: 9000 }).success).toBe(false);
    expect(PreferencesPatchSchema.safeParse({ toolDisplay: "loud" }).success).toBe(false);
  });
});
