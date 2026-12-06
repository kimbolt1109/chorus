import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { loadDesktopConfig } from "./config.js";

describe("loadDesktopConfig", () => {
  it("resolves sensible defaults and mints a unique 256-bit session token per launch", () => {
    const baseDir = resolve("C:/workspace/apps/desktop/dist");
    const env: NodeJS.ProcessEnv = { APPDATA: "C:/Users/tester/AppData/Roaming", CUSTOM: "1" };

    const first = loadDesktopConfig({ env, baseDir });
    const second = loadDesktopConfig({ env, baseDir });

    expect(first.port).toBe(0);
    expect(first.logLevel).toBe("info");
    expect(first.quitMode).toBe("direct");
    expect(first.dataDir).toBe(join("C:/Users/tester/AppData/Roaming", "chorus"));
    expect(first.serverEntry).toBe(resolve(baseDir, "..", "..", "server", "dist", "index.js"));
    expect(first.webDir).toBe(resolve(baseDir, "..", "..", "web", "dist"));
    expect(first.env.CUSTOM).toBe("1");
    expect(first.env).not.toBe(env);

    expect(first.sessionToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(second.sessionToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(first.sessionToken).not.toBe(second.sessionToken);
  });

  it("applies explicit APP_* overrides", () => {
    const config = loadDesktopConfig({
      env: {
        APP_DATA_DIR: "C:/chorus-data",
        APP_SERVER_ENTRY: "C:/custom/server.js",
        APP_WEB_DIR: "C:/custom/web",
        APP_LOG_LEVEL: "DEBUG",
        APP_PORT: "4317",
        APP_QUIT_MODE: "confirm",
      },
    });

    expect(config.dataDir).toBe("C:/chorus-data");
    expect(config.serverEntry).toBe("C:/custom/server.js");
    expect(config.webDir).toBe("C:/custom/web");
    expect(config.logLevel).toBe("debug");
    expect(config.port).toBe(4317);
    expect(config.quitMode).toBe("confirm");
  });

  it("rejects invalid APP_PORT, APP_LOG_LEVEL, and APP_QUIT_MODE values", () => {
    expect(() => loadDesktopConfig({ env: { APP_PORT: "-1" } })).toThrow(/APP_PORT/);
    expect(() => loadDesktopConfig({ env: { APP_PORT: "70000" } })).toThrow(/APP_PORT/);
    expect(() => loadDesktopConfig({ env: { APP_PORT: "abc" } })).toThrow(/APP_PORT/);
    expect(() => loadDesktopConfig({ env: { APP_LOG_LEVEL: "verbose" } })).toThrow(/APP_LOG_LEVEL/);
    expect(() => loadDesktopConfig({ env: { APP_QUIT_MODE: "tray" } })).toThrow(/APP_QUIT_MODE/);
  });
});
