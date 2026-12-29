import { describe, expect, it } from "vitest";

import {
  formatCountdown,
  isLoopbackUrl,
  isUnencryptedLink,
  looksLikeTailscaleUrl,
  pairingLink,
  phoneUrl,
} from "./phoneLink";

describe("pairingLink", () => {
  it("fills the code into the pairing page, so one scan pairs the phone", () => {
    expect(pairingLink("http://192.168.1.20:4317/pair", "K7Q-4XM")).toBe(
      "http://192.168.1.20:4317/pair?code=K7Q-4XM",
    );
  });
});

describe("phoneUrl", () => {
  it("prefers an address the phone can reach over this computer's own", () => {
    expect(phoneUrl(["http://127.0.0.1:4317/pair", "http://192.168.1.20:4317/pair"])).toBe(
      "http://192.168.1.20:4317/pair",
    );
    expect(phoneUrl(["http://127.0.0.1:4317/pair"])).toBe("http://127.0.0.1:4317/pair");
    expect(phoneUrl([])).toBeNull();
  });

  it("tells this computer's own addresses apart", () => {
    expect(isLoopbackUrl("http://127.0.0.1:4317/pair")).toBe(true);
    expect(isLoopbackUrl("http://localhost:4317/pair")).toBe(true);
    expect(isLoopbackUrl("http://[::1]:4317/pair")).toBe(true);
    expect(isLoopbackUrl("http://100.84.12.7:4317/pair")).toBe(false);
    expect(isLoopbackUrl("not a url")).toBe(false);
  });
});

describe("isUnencryptedLink", () => {
  it("is true only for a plain link that leaves this computer", () => {
    expect(isUnencryptedLink("http://192.168.1.20:4317/pair")).toBe(true);
    expect(isUnencryptedLink("http://100.84.12.7:4317/pair")).toBe(true);
    expect(isUnencryptedLink("https://192.168.1.20:4317/pair")).toBe(false);
    expect(isUnencryptedLink("http://127.0.0.1:4317/pair")).toBe(false);
    expect(isUnencryptedLink("not a url")).toBe(false);
  });

  it("tells a Tailscale address apart", () => {
    expect(looksLikeTailscaleUrl("http://100.84.12.7:4317/pair")).toBe(true);
    expect(looksLikeTailscaleUrl("http://192.168.1.20:4317/pair")).toBe(false);
    expect(looksLikeTailscaleUrl("not a url")).toBe(false);
  });
});

describe("formatCountdown", () => {
  it("counts down in minutes and seconds, then says the code expired", () => {
    const now = Date.parse("2026-12-13T10:00:00Z");
    expect(formatCountdown("2026-12-13T10:04:05Z", now)).toBe("Expires in 04:05");
    expect(formatCountdown("2026-12-13T09:59:00Z", now)).toBe("Expired");
    expect(formatCountdown("soon", now)).toBe("");
  });
});
