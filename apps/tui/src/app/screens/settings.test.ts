import type { Device } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { CLAUDE, heldAnswer, openWorkbench, type WorkbenchRig } from "@/app/workbench.fixtures.js";

const ANSWERS: Record<string, unknown> = {
  "backends.list": { clis: [] },
  "devices.list": [],
};

const preferences = {
  defaultProfileId: "claude",
  defaultMode: "ask",
  remote: { enabled: false, host: "127.0.0.1", port: 4317 },
};

/**
 * The settings section of a server that answers these methods besides the usual ones. A function
 * is asked each time.
 */
async function openSettings(answers: Record<string, unknown> = {}) {
  const app = await openWorkbench({
    answer: (method, params) => {
      const all: Record<string, unknown> = {
        ...ANSWERS,
        "preferences.get": preferences,
        ...answers,
      };
      const answer = all[method];
      return typeof answer === "function" ? answer(params) : answer;
    },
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

/** Presses a key without waiting for what it started. */
async function tap(app: WorkbenchRig, name: string, sequence?: string) {
  void app.tap(name, sequence === undefined ? {} : { sequence });
  await app.settle();
}

/** Looking up the tools starts their programs, which takes longer than a key press, or fails. */
const LATER_LOOKUPS = [
  { name: "take long", lookUp: () => new Promise(() => {}) },
  { name: "fail", lookUp: () => Promise.reject(new Error("No answer from claude")) },
];

/** `backends.list` of a server that looks its tools up at once only the first time. */
function onceQuick(lookUp: () => Promise<unknown>) {
  let lookups = 0;
  return () => {
    lookups += 1;
    return lookups === 1 ? { clis: [] } : lookUp();
  };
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

  /** A server that keeps what it is told, with `announcements` selected. */
  async function kept(lookUp: () => Promise<unknown>) {
    const stored: Record<string, unknown> = { ...preferences, announcements: "status" };
    const app = await openSettings({
      "backends.list": onceQuick(lookUp),
      "preferences.get": () => ({ ...stored }),
      "preferences.update": ({ patch }: { patch: object }) => ({ ...Object.assign(stored, patch) }),
    });
    await goTo(app, "› announcements");
    return { app, stored };
  }

  it.each(LATER_LOOKUPS)(
    "goes on with each Enter while the lookups of the tools $name",
    async ({ lookUp }) => {
      const { app, stored } = await kept(lookUp);
      for (const next of ["status_and_messages", "everything", "status"]) {
        await tap(app, "return");
        expect(app.toastText()).toBe(`announcements: ${next}.`);
        expect(app.screen()).toContain(`Currently ${next}.`);
      }
      expect(app.sent("preferences.update")).toHaveLength(3);

      stored.announcements = "everything";
      await tap(app, "return");
      expect(app.toastText()).toBe("announcements is everything now. Enter changes it.");
      expect(app.screen()).toContain("Currently everything.");
    },
  );

  it("stays as it was changed while the section was loaded again", async () => {
    const tools = heldAnswer<object>();
    const { app } = await kept(() => tools.promise);
    await tap(app, "r", "r");
    await tap(app, "return");
    tools.give({ clis: [] });
    await app.settle();
    expect(app.screen()).toContain("Currently status_and_messages.");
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

  it.each(LATER_LOOKUPS)(
    "goes on with each press while the lookups of the tools $name",
    async ({ lookUp }) => {
      let isAllowed = true;
      const app = await openSettings({
        "backends.list": onceQuick(lookUp),
        "devices.list": () => [phone(isAllowed)],
        "devices.updatePermissions": ({ permissions }: Pick<Device, "permissions">) => {
          isAllowed = permissions.filesystemWrite;
          return phone(isAllowed);
        },
      });
      await goTo(app, "› Pixel");
      for (const next of [false, true]) {
        await tap(app, "w", "w");
        expect(isAllowed).toBe(next);
        expect(app.screen()).toContain(`Can edit files: ${next ? "yes" : "no"}`);
      }
      isAllowed = false;
      await tap(app, "w", "w");
      expect(app.toastText()).toBe("Pixel cannot edit files now. Press w to change it.");
      expect(app.screen()).toContain("Can edit files: no");
    },
  );
});

describe("what the server is asked for and shown in a dialog", () => {
  const backend = {
    id: "b1",
    name: "Proxy",
    baseUrl: "http://127.0.0.1:1",
    modelName: "m",
    hasAuthToken: true,
    authTokenMasked: "sk-…9",
  };
  const cli = {
    cli: "claude",
    displayName: "Claude Code",
    installed: true,
    version: "1",
    activeSummary: "sign-in",
    auth: { loggedIn: true, accountLabel: null },
    everywhere: { backendId: null },
    externalOverride: null,
    envConflicts: [],
    configPath: "settings.json",
    backends: [backend],
  };
  const diagnostics = {
    uptimeSeconds: 60,
    memoryRssBytes: 0,
    memoryHeapUsedBytes: 0,
    dbSizeBytes: 0,
    dbReclaimableBytes: 0,
    eventCount: 0,
    usageRecordCount: 0,
    activeChildren: [],
    recentLogs: [{ t: "10:00", level: "info", msg: "Started" }],
  };
  const pairing = {
    code: "K7Q-4XM",
    expiresAt: "2026-12-27T10:05:00.000Z",
    urls: ["http://192.168.1.20:4317/pair"],
    permissions: { filesystemWrite: true },
  };
  const cases = [
    {
      name: "a token",
      method: "backends.reveal",
      answer: { authToken: "sk-secret-9" },
      shown: "sk-secret-9",
      ask: async (app: WorkbenchRig) => {
        await goTo(app, "› Proxy");
        void app.tap("v", { sequence: "v" });
      },
      later: "Token not shown: press v on Proxy in Settings again.",
    },
    {
      name: "a pairing code",
      method: "devices.createPairingCode",
      answer: pairing,
      shown: "K7Q-4XM",
      ask: async (app: WorkbenchRig) => {
        await app.type("n");
        void app.tap("return");
      },
      later: "Pairing code not shown: press n in Settings for a new one.",
    },
    {
      name: "the diagnostics",
      method: "maintenance.diagnostics",
      answer: diagnostics,
      shown: "10:00 info Started",
      ask: async (app: WorkbenchRig) => {
        await goTo(app, "› Diagnostics");
        void app.tap("return");
      },
      later: "Diagnostics are ready: press Enter on them in Settings again.",
    },
  ];

  /** Asks for it; the server answers when `answer` is called. */
  async function asked({ method, answer, ask }: (typeof cases)[number]) {
    const held = heldAnswer<object>();
    const app = await openSettings({
      "backends.list": { clis: [cli] },
      [method]: held.promise,
    });
    await ask(app);
    await app.settle();
    return {
      app,
      give: async () => {
        held.give(answer);
        await app.settle();
      },
    };
  }

  it.each(cases)("is shown at once when the owner waited for $name", async (item) => {
    const { app, give } = await asked(item);
    await give();
    expect(app.workbench.state().modal).toMatchObject({ kind: "notice" });
    expect(app.screen()).toContain(item.shown);
    expect(app.toastText()).toBeUndefined();
  });

  it.each(cases)("does not come over the conversation: $name", async (item) => {
    const { app, give } = await asked(item);
    await app.press("escape");
    await app.type("one moment");
    await give();
    expect(app.workbench.state()).toMatchObject({ modal: null, draft: { text: "one moment" } });
    expect(app.screen()).not.toContain(item.shown);
    expect(app.toastText()).toBe(item.later);
  });

  it.each(cases)("does not replace what the owner is writing: $name", async (item) => {
    const { app, give } = await asked(item);
    await app.press("escape");
    await app.type("/files");
    await app.press("return");
    await app.type("/");
    await app.type("notes");
    await give();
    expect(app.workbench.state().modal).toMatchObject({ kind: "prompt", value: { text: "notes" } });
    expect(app.toastText()).toBe(item.later);
  });

  it("does not ask again for a token that is on the screen", async () => {
    const [token] = cases;
    const { app, give } = await asked(token!);
    void app.tap("v", { sequence: "v" });
    await app.settle();
    await give();
    expect(app.screen()).toContain(token!.shown);
    expect(app.toastText()).toBeUndefined();
  });
});
