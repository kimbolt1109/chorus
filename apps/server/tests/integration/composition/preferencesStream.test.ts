import { randomBytes } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

import { PreferencesSchema, type Preferences } from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createChorusApp, type ChorusApp } from "@/index.js";
import { createTempDir, hermeticEnv, removeTempDirs } from "@tests/support/gitRepo.js";
import { RpcSocket } from "@tests/support/rpcSocket.js";

vi.setConfig({ testTimeout: 30_000 });

const WAIT = { timeout: 10_000, interval: 20 };

describe("the settings a window follows", () => {
  let app: ChorusApp;
  let windows: RpcSocket[];
  let openWindow: () => Promise<RpcSocket>;

  beforeEach(async () => {
    const dataDir = createTempDir("uriel settings ");
    const sessionToken = randomBytes(24).toString("base64url");
    app = createChorusApp({
      config: {
        port: 0,
        host: "127.0.0.1",
        dataDir,
        logLevel: "error",
        sessionToken,
        webDir: null,
        publicUrl: "http://127.0.0.1",
        env: hermeticEnv(),
      },
      homeDir: join(dataDir, "home"),
      startBackgroundWork: false,
    });
    app.server.listen(0, "127.0.0.1");
    await once(app.server, "listening");
    const { port } = app.server.address() as AddressInfo;
    windows = [];
    openWindow = async () => {
      const window = new RpcSocket(
        `ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(sessionToken)}`,
      );
      windows.push(window);
      await window.ready();
      return window;
    };
  });

  afterEach(async () => {
    for (const window of windows) window.close();
    await app.close();
    removeTempDirs();
  });

  const shownIn = (window: RpcSocket): Preferences[] =>
    window.streamed
      .filter((frame) => frame.t === "snap")
      .map((frame) => PreferencesSchema.parse(frame.data));

  it("reach every open window when one of them changes a setting", async () => {
    const [here, there] = [await openWindow(), await openWindow()];
    there.subscribe({ kind: "preferences" });
    await vi.waitFor(() => expect(shownIn(there)).toHaveLength(1), WAIT);
    expect(shownIn(there)[0]?.terminalJoin).toBe(false);

    await here.call("preferences.update", { patch: { terminalJoin: true } });
    await here.call("preferences.update", { patch: { keybindings: { "usage.open": null } } });

    await vi.waitFor(() => expect(shownIn(there)).toHaveLength(3), WAIT);
    expect(shownIn(there).at(-1)).toMatchObject({
      terminalJoin: true,
      keybindings: { "usage.open": null },
    });
  });

  it("are there before the answer to the change itself", async () => {
    const window = await openWindow();
    window.subscribe({ kind: "preferences" });
    await window.call("preferences.update", { patch: { boringSidebar: true } });
    expect(shownIn(window).at(-1)?.boringSidebar).toBe(true);
  });
});
