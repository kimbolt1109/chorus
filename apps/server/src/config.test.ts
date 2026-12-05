import { describe, expect, it } from "vitest";

import { loadConfig } from "./config.js";

describe("loadConfig", () => {
  it("defaults the port to 3001 when APP_PORT is unset", () => {
    expect(loadConfig({})).toEqual({ port: 3001 });
  });

  it("reads an integer port from APP_PORT", () => {
    expect(loadConfig({ APP_PORT: "8080" })).toEqual({ port: 8080 });
  });

  it("rejects a non-numeric APP_PORT", () => {
    expect(() => loadConfig({ APP_PORT: "not-a-port" })).toThrow(/APP_PORT/);
  });

  it("rejects an out-of-range APP_PORT", () => {
    expect(() => loadConfig({ APP_PORT: "70000" })).toThrow(/APP_PORT/);
  });
});
