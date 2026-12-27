import { describe, expect, it } from "vitest";

import { CLAUDE, openWorkbench, type WorkbenchRig } from "@/app/workbench.fixtures.js";

const ANSWERS: Record<string, unknown> = {
  "backends.list": { clis: [] },
  "devices.list": [],
};

const preferences = {
  defaultProfileId: "claude",
  defaultMode: "ask",
  remote: { enabled: false, host: "127.0.0.1", port: 4317 },
};

/** The settings section of a server that answers these methods besides the usual ones. */
async function openSettings(answers: Record<string, unknown> = {}) {
  const app = await openWorkbench({
    answer: (method) => ({ ...ANSWERS, "preferences.get": preferences, ...answers })[method],
  });
  await app.type("/settings");
  await app.press("return");
  app.screen();
  return app;
}

/** Goes down until the screen shows this. */
async function goTo(app: WorkbenchRig, words: string) {
  for (let step = 0; step < 60 && !app.screen().includes(words); step += 1) await app.press("down");
  expect(app.screen()).toContain(words);
}

describe("the providers in the settings", () => {
  it("are shown as they are now, and a key goes by that", async () => {
    const app = await openSettings();
    const off = { ...CLAUDE, profile: { ...CLAUDE.profile, enabled: false } };
    app.event("shell", { type: "provider.upserted", entry: off });
    expect(app.screen()).toContain("disabled");
    await app.type("e");
    expect(app.sent("providers.saveProfile")).toMatchObject([{ profile: { enabled: true } }]);
  });
});

describe("a preference", () => {
  const rows = [
    { key: "grokBotEnabled", label: "GrokBot", shown: true, current: false, next: true },
    {
      key: "announcements",
      label: "announcements",
      shown: "status",
      current: "status_and_messages",
      next: "everything",
    },
  ];

  /** The settings on this row; the preference changes elsewhere after they were loaded. */
  async function changedElsewhere({ key, label, shown, current }: (typeof rows)[number]) {
    const answers = { "preferences.get": { ...preferences, [key]: shown } };
    const app = await openSettings(answers);
    await goTo(app, `› ${label}`);
    expect(app.screen()).toContain(`Currently ${String(shown)}.`);
    answers["preferences.get"] = { ...preferences, [key]: current };
    return { app, answers };
  }

  it.each(rows)("$label is shown as it is now, before it is changed", async (row) => {
    const { app } = await changedElsewhere(row);
    await app.press("return");
    expect(app.sent("preferences.update")).toEqual([]);
    expect(app.screen()).toContain(`Currently ${String(row.current)}.`);
    expect(app.toastText()).toBe(`${row.label} is ${String(row.current)} now. Enter changes it.`);

    await app.press("return");
    expect(app.sent("preferences.update")).toEqual([{ patch: { [row.key]: row.next } }]);
    expect(app.toastText()).toBe(`${row.label}: ${String(row.next)}.`);
  });
});

describe("what a device may do", () => {
  const phone = (filesystemWrite: boolean) => ({
    id: "d1",
    name: "Pixel",
    createdAt: "2026-12-01T10:00:00.000Z",
    lastSeenAt: null,
    permissions: { filesystemWrite },
  });

  it("is changed from what is shown", async () => {
    const answers = { "devices.list": [phone(true)] };
    const app = await openSettings(answers);
    await goTo(app, "› Pixel");
    await app.type("w");
    expect(app.sent("devices.updatePermissions")).toEqual([
      { deviceId: "d1", permissions: { filesystemWrite: false } },
    ]);
    expect(app.toastText()).toBe("Pixel can no longer edit files.");
  });

  it("is shown as it is now when it was changed elsewhere", async () => {
    const answers = { "devices.list": [phone(true)] };
    const app = await openSettings(answers);
    await goTo(app, "› Pixel");
    answers["devices.list"] = [phone(false)];
    await app.type("w");
    expect(app.sent("devices.updatePermissions")).toEqual([]);
    expect(app.screen()).toContain("Can edit files: no");
    expect(app.toastText()).toBe("Pixel cannot edit files now. Press w to change it.");
  });

  it("is not asked for a device that was removed", async () => {
    const answers: Record<string, unknown> = { "devices.list": [phone(true)] };
    const app = await openSettings(answers);
    await goTo(app, "› Pixel");
    answers["devices.list"] = [];
    await app.type("w");
    expect(app.sent("devices.updatePermissions")).toEqual([]);
    expect(app.screen()).toContain("0 paired");
    expect(app.toastText()).toBe("Pixel is not paired any more.");
  });
});
