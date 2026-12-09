import { ValidationError } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { DEFAULT_SERVER_URL, loadConfig, normalizeServerUrl } from "./config.js";

describe("loadConfig", () => {
  it("uses default loopback URL and null token when env is empty", () => {
    const config = loadConfig({});
    expect(config.serverUrl).toBe(DEFAULT_SERVER_URL);
    expect(config.serverUrl).toBe("http://127.0.0.1:4317");
    expect(config.sessionToken).toBeNull();
    expect(config.noColor).toBe(false);
  });

  it("prefers APP_URIEL_URL over APP_SERVER_URL and trims trailing slashes", () => {
    const config = loadConfig({
      APP_URIEL_URL: "https://uriel.internal:8443/api/",
      APP_SERVER_URL: "http://127.0.0.1:3001",
      APP_SESSION_TOKEN: "  secret-token-123  ",
    });
    expect(config.serverUrl).toBe("https://uriel.internal:8443/api");
    expect(config.sessionToken).toBe("secret-token-123");
  });

  it("falls back to APP_SERVER_URL when APP_URIEL_URL is blank", () => {
    const config = loadConfig({
      APP_URIEL_URL: "   ",
      APP_SERVER_URL: "http://127.0.0.1:3001/",
    });
    expect(config.serverUrl).toBe("http://127.0.0.1:3001");
  });

  it("respects NO_COLOR only when non-empty", () => {
    expect(loadConfig({ NO_COLOR: "1" }).noColor).toBe(true);
    expect(loadConfig({ NO_COLOR: "true" }).noColor).toBe(true);
    expect(loadConfig({ NO_COLOR: "" }).noColor).toBe(false);
    expect(loadConfig({ NO_COLOR: "   " }).noColor).toBe(false);
  });

  it("strips APP_SESSION_TOKEN and ELECTRON_RUN_AS_NODE from child env", () => {
    const config = loadConfig({
      PATH: "/usr/bin",
      APP_SESSION_TOKEN: "secret",
      ELECTRON_RUN_AS_NODE: "1",
    });
    expect(config.env.PATH).toBe("/usr/bin");
    expect(config.env.APP_SESSION_TOKEN).toBeUndefined();
    expect(config.env.ELECTRON_RUN_AS_NODE).toBeUndefined();
  });

  it("rejects invalid or non-HTTP URLs", () => {
    expect(() => normalizeServerUrl("not-a-url")).toThrow(ValidationError);
    expect(() => normalizeServerUrl("ftp://127.0.0.1:4317")).toThrow(ValidationError);
    expect(() => normalizeServerUrl("http://127.0.0.1:4317/?foo=bar")).toThrow(ValidationError);
  });
});
