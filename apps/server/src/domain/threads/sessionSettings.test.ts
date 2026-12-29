import type { PermissionMode, ProviderSession, Thread } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { replayCapabilities } from "@/infrastructure/providers/replay/replayCapabilities.js";
import { aThread } from "@tests/support/entities.js";

import {
  keepsPinnedSettings,
  matchSettings,
  pinnedSettingsKey,
  settingsOf,
} from "./sessionSettings.js";

/** The modes a session opened in `opened` is told, when its thread stands at `now`. */
async function told(opened: PermissionMode, now: PermissionMode | null, switches = true) {
  const asked: PermissionMode[] = [];
  const session = {
    capabilities: { supportsModeSwitch: switches },
    setMode: async (mode: PermissionMode) => {
      asked.push(mode);
    },
  } as unknown as ProviderSession;
  const wanted = () => (now === null ? null : settingsOf(aThread({ mode: now })));
  await matchSettings(session, settingsOf(aThread({ mode: opened })), wanted);
  return asked;
}

describe("a mode set while a session was opening", () => {
  it("reaches the session", async () => {
    expect(await told("auto", "ask")).toEqual(["ask"]);
    expect(await told("full", "plan")).toEqual(["plan"]);
  });

  it("is left alone when nothing changed or the thread is gone", async () => {
    expect(await told("ask", "ask")).toEqual([]);
    expect(await told("auto", null)).toEqual([]);
  });

  it("is not asked for when only a new session could take it", async () => {
    expect(await told("ask", "full")).toEqual([]);
    expect(await told("auto", "ask", false)).toEqual([]);
  });
});

describe("the settings that need a new session", () => {
  const key = (mode: PermissionMode, model: string, switches: boolean) =>
    pinnedSettingsKey(
      {
        supportsModeSwitch: switches,
        supportsModelSwitch: switches,
      } as ProviderSession["capabilities"],
      aThread({ mode, model: { model } }),
    );

  it("are only full access when the CLI can switch the rest", () => {
    expect(key("ask", "a", true)).toBe(key("edits", "b", true));
    expect(key("ask", "a", true)).not.toBe(key("full", "a", true));
  });

  it("wait for work in the background when only light was switched", () => {
    const capabilities = { ...replayCapabilities(), lightThreads: "keepsProject" as const };
    const opened = aThread({ mode: "ask" });
    const keeps = (now: Partial<Thread>, hasBackgroundWork: boolean) => {
      const pinnedKey = pinnedSettingsKey(capabilities, opened);
      const live = { pinnedKey, hasBackgroundWork };
      return keepsPinnedSettings(capabilities, live, { ...opened, ...now });
    };
    expect(keeps({}, false)).toBe(true);
    expect(keeps({ light: true }, false)).toBe(false);
    expect(keeps({ light: true }, true)).toBe(true);
    expect(keeps({ mode: "full" }, true)).toBe(false);
    expect(keeps({ light: true, mode: "full" }, true)).toBe(false);
  });

  it("are the mode and the model when it cannot", () => {
    expect(key("ask", "a", false)).not.toBe(key("edits", "a", false));
    expect(key("ask", "a", false)).not.toBe(key("ask", "b", false));
  });
});
