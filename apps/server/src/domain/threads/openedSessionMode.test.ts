import type { PermissionMode, ProviderSession } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { aThread } from "@tests/support/entities.js";

import { applyModeSetWhileOpening } from "./openedSessionMode.js";

/** The modes a session opened in `opened` is told, when its thread stands at `now`. */
async function told(opened: PermissionMode, now: PermissionMode | null, switches = true) {
  const asked: PermissionMode[] = [];
  const session = {
    capabilities: { supportsModeSwitch: switches },
    setMode: async (mode: PermissionMode) => {
      asked.push(mode);
    },
  } as unknown as ProviderSession;
  const getThread = () => (now === null ? null : aThread({ mode: now }));
  await applyModeSetWhileOpening({ getThread }, aThread({ mode: opened }), session);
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
