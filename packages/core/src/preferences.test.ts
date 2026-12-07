import { describe, expect, it } from "vitest";

import { DEFAULT_PREFERENCES, PreferencesSchema } from "./preferences.js";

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
    expect(decoded.workingSection).toBe(true);
    expect(decoded.performanceProfile).toBe("balanced");
    expect(decoded.usageRetentionDays).toBe(92);
    expect(decoded.keybindings).toEqual({});
    expect(decoded.customPrices).toEqual({});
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
