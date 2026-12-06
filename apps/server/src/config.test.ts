import { describe, expect, it } from "vitest";

import { loadConfig } from "./config.js";

const LOOPBACK_HOSTS = ["127.0.0.1", "localhost", "::1"];

describe("loadConfig", () => {
  it("defaults the port to 3001 when APP_PORT is unset", () => {
    expect(loadConfig({}).port).toBe(3001);
  });

  it("reads an integer port from APP_PORT", () => {
    expect(loadConfig({ APP_PORT: "8080" }).port).toBe(8080);
  });

  it("rejects a non-numeric APP_PORT", () => {
    expect(() => loadConfig({ APP_PORT: "not-a-port" })).toThrow(/APP_PORT/);
  });

  it("rejects an out-of-range APP_PORT", () => {
    expect(() => loadConfig({ APP_PORT: "70000" })).toThrow(/APP_PORT/);
  });

  it("binds loopback and mints a session token by default", () => {
    const config = loadConfig({});

    expect(config.host).toBe("127.0.0.1");
    expect(config.sessionToken.length).toBeGreaterThanOrEqual(32);
    expect(config.logLevel).toBe("info");
    expect(config.webDir).toBeNull();
  });

  it.each(LOOPBACK_HOSTS)("allows %s without a configured token", (host) => {
    expect(() => loadConfig({ APP_HOST: host })).not.toThrow();
  });

  it("refuses to bind beyond loopback without a strong session token", () => {
    expect(() => loadConfig({ APP_HOST: "0.0.0.0" })).toThrow(/APP_SESSION_TOKEN/);
    expect(() => loadConfig({ APP_HOST: "0.0.0.0", APP_SESSION_TOKEN: "short" })).toThrow(
      /APP_SESSION_TOKEN/,
    );
  });

  it("reads host, data dir, log level, web dir and public url from the environment", () => {
    const config = loadConfig({
      APP_HOST: "192.168.1.10",
      APP_SESSION_TOKEN: "x".repeat(43),
      APP_DATA_DIR: joinForTest("data"),
      APP_LOG_LEVEL: "debug",
      APP_WEB_DIR: joinForTest("web"),
      APP_PUBLIC_URL: "https://chorus.example.com",
    });

    expect(config.host).toBe("192.168.1.10");
    expect(config.dataDir).toBe(joinForTest("data"));
    expect(config.logLevel).toBe("debug");
    expect(config.webDir).toBe(joinForTest("web"));
    expect(config.publicUrl).toBe("https://chorus.example.com");
  });

  it("rejects an unknown log level", () => {
    expect(() => loadConfig({ APP_LOG_LEVEL: "loud" })).toThrow(/APP_LOG_LEVEL/);
  });
});

function joinForTest(name: string): string {
  return `C:\\chorus-test\\${name}`;
}
