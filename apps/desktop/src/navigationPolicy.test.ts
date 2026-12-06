import { describe, expect, it } from "vitest";

import {
  buildLaunchUrl,
  buildRouteUrl,
  decideNavigationAction,
  isInternalAppUrl,
  isSafeExternalUrl,
} from "./navigationPolicy.js";

const APP_ORIGIN = "http://127.0.0.1:43210";

describe("buildLaunchUrl and buildRouteUrl", () => {
  it("constructs loopback launch URL with URL-encoded hash token", () => {
    expect(buildLaunchUrl(43210, "abc+def/=")).toBe(
      "http://127.0.0.1:43210/#token=abc%2Bdef%2F%3D",
    );
  });

  it("rejects invalid ports or empty session tokens", () => {
    expect(() => buildLaunchUrl(0, "tok")).toThrow(/Port/);
    expect(() => buildLaunchUrl(70000, "tok")).toThrow(/Port/);
    expect(() => buildLaunchUrl(43210, "   ")).toThrow(/sessionToken/);
  });

  it("constructs internal route URLs and rejects protocol-relative escapes", () => {
    expect(buildRouteUrl(43210, "/t/thread-1")).toBe("http://127.0.0.1:43210/t/thread-1");
    expect(buildRouteUrl(43210, "settings", "tok")).toBe(
      "http://127.0.0.1:43210/settings#token=tok",
    );
    expect(() => buildRouteUrl(43210, "//evil.example/phish")).toThrow(/Invalid internal route/);
  });
});

describe("isInternalAppUrl", () => {
  it("allows URLs matching the exact loopback origin and scheme", () => {
    expect(isInternalAppUrl("http://127.0.0.1:43210/", APP_ORIGIN)).toBe(true);
    expect(isInternalAppUrl("http://127.0.0.1:43210/t/abc?tab=diff#top", APP_ORIGIN)).toBe(true);
  });

  it("blocks mismatched port, host, protocol, credentials, and blob/file schemes", () => {
    expect(isInternalAppUrl("http://127.0.0.1:9999/", APP_ORIGIN)).toBe(false);
    expect(isInternalAppUrl("http://localhost:43210/", APP_ORIGIN)).toBe(false);
    expect(isInternalAppUrl("https://127.0.0.1:43210/", APP_ORIGIN)).toBe(false);
    expect(isInternalAppUrl("http://127.0.0.1:43210.evil.com/", APP_ORIGIN)).toBe(false);
    expect(isInternalAppUrl("http://user:pass@127.0.0.1:43210/", APP_ORIGIN)).toBe(false);
    expect(isInternalAppUrl("blob:http://127.0.0.1:43210/uuid", APP_ORIGIN)).toBe(false);
    expect(isInternalAppUrl("file:///C:/Windows/System32/cmd.exe", APP_ORIGIN)).toBe(false);
    expect(isInternalAppUrl("javascript:alert(1)", APP_ORIGIN)).toBe(false);
  });
});

describe("isSafeExternalUrl", () => {
  it("allows only http and https URLs", () => {
    expect(isSafeExternalUrl("https://github.com/chorus/app")).toBe(true);
    expect(isSafeExternalUrl("http://example.com/docs?q=1")).toBe(true);
  });

  it("blocks dangerous schemes, control characters, and malformed URLs", () => {
    expect(isSafeExternalUrl("file:///C:/Windows/win.ini")).toBe(false);
    expect(isSafeExternalUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeExternalUrl("cmd:/c calc")).toBe(false);
    expect(isSafeExternalUrl("ms-msdt:/id PCWDiagnostic")).toBe(false);
    expect(isSafeExternalUrl("data:text/html,<script>alert(1)</script>")).toBe(false);
    expect(isSafeExternalUrl("smb://attacker/share")).toBe(false);
    expect(isSafeExternalUrl("https://example.com/\nnewline")).toBe(false);
    expect(isSafeExternalUrl(" https://example.com")).toBe(false);
    expect(isSafeExternalUrl("")).toBe(false);
  });
});

describe("decideNavigationAction", () => {
  it("classifies internal, safe external, and blocked URLs", () => {
    expect(decideNavigationAction("http://127.0.0.1:43210/settings", APP_ORIGIN)).toBe("allow");
    expect(decideNavigationAction("https://openai.com", APP_ORIGIN)).toBe("open-external");
    expect(decideNavigationAction("file:///etc/passwd", APP_ORIGIN)).toBe("block");
    expect(decideNavigationAction("javascript:void(0)", APP_ORIGIN)).toBe("block");
  });
});
