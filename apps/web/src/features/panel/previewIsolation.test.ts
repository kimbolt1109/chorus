import type { LocalPreviewSession } from "@chorus/core";
import { describe, expect, it } from "vitest";

import {
  canUseIsolatedPreview,
  isLoopbackHost,
  previewFrame,
  previewSource,
} from "./previewIsolation";

function session(overrides: Partial<LocalPreviewSession> = {}): LocalPreviewSession {
  return {
    id: "preview-1",
    targetOrigin: "http://127.0.0.1:5173",
    initialPath: "/app",
    proxyBaseUrl: "/api/preview/preview-1/",
    previewOrigin: "http://127.0.0.1:4010",
    grant: "grant value+1",
    createdAt: "2026-12-08T10:00:00.000Z",
    ...overrides,
  };
}

describe("previewFrame", () => {
  it("uses the isolated origin with allow-same-origin when the page is on the preview host", () => {
    const frame = previewFrame(session(), "127.0.0.1", true);
    expect(frame.isolated).toBe(true);
    expect(frame.src).toBe(
      "http://127.0.0.1:4010/api/preview/preview-1/_auth?grant=grant%20value%2B1",
    );
    expect(frame.sandbox.split(" ")).toContain("allow-same-origin");
  });

  it("loads the preview path on the isolated origin without the grant on reload", () => {
    const frame = previewFrame(session(), "127.0.0.1", false);
    expect(frame.src).toBe("http://127.0.0.1:4010/api/preview/preview-1/app");
    expect(frame.sandbox.split(" ")).toContain("allow-same-origin");
  });

  it.each(["localhost", "[::1]", "::1", "192.168.1.20", "chorus.example.test"])(
    "falls back to the main-origin proxy without allow-same-origin when the page is on %s",
    (hostname) => {
      const frame = previewFrame(session(), hostname, true);
      expect(frame.isolated).toBe(false);
      expect(frame.src).toBe("/api/preview/preview-1/app");
      expect(frame.sandbox.split(" ")).not.toContain("allow-same-origin");
      expect(frame.sandbox).toContain("allow-scripts");
    },
  );

  it("falls back when the server did not bind an isolated origin or issue a grant", () => {
    expect(previewFrame(session({ previewOrigin: undefined }), "127.0.0.1", true).isolated).toBe(
      false,
    );
    expect(previewFrame(session({ grant: undefined }), "127.0.0.1", true).isolated).toBe(false);
  });
});

describe("canUseIsolatedPreview", () => {
  it("requires the page hostname to equal the preview origin hostname, ignoring case", () => {
    const local = session({ previewOrigin: "http://localhost:4010" });
    expect(canUseIsolatedPreview(local, "LOCALHOST")).toBe(true);
    expect(canUseIsolatedPreview(local, "127.0.0.1")).toBe(false);
    expect(canUseIsolatedPreview(session(), "localhost")).toBe(false);
  });

  it("matches an IPv6 loopback page against the bracketed origin", () => {
    const v6 = session({ previewOrigin: "http://[::1]:4010" });
    expect(canUseIsolatedPreview(v6, "[::1]")).toBe(true);
    expect(canUseIsolatedPreview(v6, "::1")).toBe(true);
    expect(canUseIsolatedPreview(v6, "127.0.0.1")).toBe(false);
  });

  it("never trusts a preview origin that is not loopback or not a URL", () => {
    expect(
      canUseIsolatedPreview(session({ previewOrigin: "http://192.168.1.20:4010" }), "192.168.1.20"),
    ).toBe(false);
    expect(canUseIsolatedPreview(session({ previewOrigin: "not a url" }), "not a url")).toBe(false);
  });
});

describe("previewSource and isLoopbackHost", () => {
  it("joins the proxy base and the initial path with exactly one slash", () => {
    expect(previewSource(session({ initialPath: "app" }))).toBe("/api/preview/preview-1/app");
    expect(previewSource(session({ initialPath: "/" }))).toBe("/api/preview/preview-1/");
  });

  it("recognises loopback hosts in every spelling the browser reports", () => {
    for (const host of ["127.0.0.1", "localhost", "LocalHost", "::1", "[::1]"]) {
      expect(isLoopbackHost(host), host).toBe(true);
    }
    expect(isLoopbackHost("192.168.1.20")).toBe(false);
    expect(isLoopbackHost("localhost.example.test")).toBe(false);
  });
});
