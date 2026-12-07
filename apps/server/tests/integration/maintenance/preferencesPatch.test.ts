import { afterEach, describe, expect, it, vi } from "vitest";

import {
  startAutomationHarness,
  type AutomationHarness,
} from "@tests/integration/automation/automationHarness.js";
import { removeTempDirs } from "@tests/support/gitRepo.js";

vi.setConfig({ testTimeout: 60_000 });

const NON_DEFAULTS = {
  keybindings: { "command.palette": "Mod+K", "sidebar.toggle": null },
  toolDisplay: "zen",
  announcements: "everything",
  colorblindDiff: true,
  diffLayout: "split",
  panelMotionMs: 220,
  autoSettleDays: 3,
  usageRetentionDays: 30,
  customPrices: {
    "replay-fast": { inputPerMillion: 10, outputPerMillion: 20, cachedInputPerMillion: 1 },
  },
} as const;

describe("preferences.update patch semantics (integration)", () => {
  const harnesses: AutomationHarness[] = [];

  async function boot() {
    const harness = await startAutomationHarness({ startBackgroundWork: false });
    harnesses.push(harness);
    return harness;
  }

  afterEach(async () => {
    for (const harness of harnesses.splice(0)) await harness.close();
    removeTempDirs();
  });

  it("changes only the key a one-key patch names and keeps every other preference", async () => {
    const harness = await boot();
    const configured = await harness.call("preferences.update", { patch: NON_DEFAULTS });
    expect(configured).toMatchObject(NON_DEFAULTS);
    expect(configured.sendKey).toBe("enter");

    const updated = await harness.call("preferences.update", { patch: { sendKey: "mod-enter" } });

    expect(updated).toEqual({ ...configured, sendKey: "mod-enter" });
    expect(await harness.call("preferences.get", {})).toEqual(updated);
  });

  it("keeps the other preferences across a restart after a one-key patch", async () => {
    const harness = await boot();
    await harness.call("preferences.update", { patch: NON_DEFAULTS });
    await harness.call("preferences.update", { patch: { sendKey: "mod-enter" } });

    await harness.restart();

    const reloaded = await harness.call("preferences.get", {});
    expect(reloaded).toMatchObject({ ...NON_DEFAULTS, sendKey: "mod-enter" });
  });

  it("still lets a patch reset a preference to its default explicitly", async () => {
    const harness = await boot();
    await harness.call("preferences.update", { patch: NON_DEFAULTS });

    const updated = await harness.call("preferences.update", {
      patch: { keybindings: {}, colorblindDiff: false },
    });

    expect(updated).toMatchObject({
      keybindings: {},
      colorblindDiff: false,
      toolDisplay: "zen",
      customPrices: NON_DEFAULTS.customPrices,
    });
  });

  it("rejects an invalid value without touching the stored preferences", async () => {
    const harness = await boot();
    const before = await harness.call("preferences.update", { patch: NON_DEFAULTS });

    await expect(
      harness.call("preferences.update", { patch: { panelMotionMs: 9_000 } }),
    ).rejects.toThrow();

    expect(await harness.call("preferences.get", {})).toEqual(before);
  });
});
