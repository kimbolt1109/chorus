import { describe, expect, it } from "vitest";

import { CLAUDE, openWorkbench } from "@/app/workbench.fixtures.js";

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
    answer: (method) =>
      method === "preferences.get" ? preferences : { ...ANSWERS, ...answers }[method],
  });
  await app.type("/settings");
  await app.press("return");
  app.screen();
  return app;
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
