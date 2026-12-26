import { describe, expect, it } from "vitest";

import { isTailscaleHost } from "./tailscaleAddress.js";

describe("isTailscaleHost", () => {
  it("knows the whole range Tailscale gives out, and nothing beside it", () => {
    for (const host of ["100.64.0.0", "100.84.12.7", "100.127.255.255"]) {
      expect(isTailscaleHost(host), host).toBe(true);
    }
    for (const host of [
      "100.63.255.255",
      "100.128.0.0",
      "192.168.1.20",
      "10.100.64.1",
      "1100.64.0.1",
    ]) {
      expect(isTailscaleHost(host), host).toBe(false);
    }
  });

  it("knows a Tailscale name, but not a name that only contains one", () => {
    expect(isTailscaleHost("desk.tail1234.ts.net")).toBe(true);
    expect(isTailscaleHost("DESK.Tail1234.TS.NET")).toBe(true);
    expect(isTailscaleHost("ts.net.example.com")).toBe(false);
    expect(isTailscaleHost("localhost")).toBe(false);
  });
});
