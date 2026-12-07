import { ConflictError, NotFoundError, ValidationError } from "@chorus/core";
import { describe, expect, it } from "vitest";

import {
  assertLoopbackUrl,
  normalizePreviewHeaders,
  PreviewService,
  stripChorusCookies,
} from "./previewService.js";
import type {
  LocalServerScannerPort,
  PreviewProxyPort,
  PreviewProxyRequest,
} from "./previewPort.js";

function createRig(options: { ownPort?: number | null } = {}) {
  const requests: PreviewProxyRequest[] = [];
  const answers: Array<{ status: number; headers: Record<string, string>; body: string }> = [];
  let nextId = 1;

  const proxy: PreviewProxyPort = {
    async fetch(request) {
      requests.push(request);
      const answer = answers.shift() ?? { status: 200, headers: {}, body: "" };
      return {
        status: answer.status,
        headers: answer.headers,
        body: Buffer.from(answer.body, "utf8"),
      };
    },
  };
  const scanner: LocalServerScannerPort = {
    scan: async () => [],
  };
  const service = new PreviewService({
    proxy,
    scanner,
    clock: () => "2026-12-07T12:00:00.000Z",
    newId: () => `preview-${nextId++}`,
    ownPort: () => options.ownPort ?? null,
  });

  return {
    service,
    requests,
    answer(status: number, headers: Record<string, string>, body = "") {
      answers.push({ status, headers, body });
    },
  };
}

describe("assertLoopbackUrl", () => {
  it.each([
    "http://127.0.0.1:5173",
    "http://127.0.0.1:5173/app?x=1",
    "http://localhost:3000/",
    "http://LOCALHOST:3000/",
    "http://[::1]:8080/index.html",
    "https://127.0.0.1:8443/",
    "https://localhost:8443/",
  ])("accepts %s", (url) => {
    expect(assertLoopbackUrl(url, 4317).port).not.toBe("");
  });

  it.each([
    "http://example.com",
    "http://example.com:8080/",
    "http://169.254.169.254/latest/meta-data",
    "http://10.0.0.1:3000/",
    "http://192.168.1.10:8080/",
    "http://0.0.0.0:3000/",
    "http://2130706433:3000/",
    "http://0x7f000001:3000/",
    "http://localhost.evil.example:3000/",
    "http://127.0.0.1.nip.io:3000/",
    "http://user:secret@127.0.0.1:3000/",
    "http://127.0.0.1:3000@evil.example/",
    "ftp://127.0.0.1:3000/",
    "file:///etc/passwd",
    "http://127.0.0.1/",
    "http://127.0.0.1:/",
    "http://127.0.0.1:99999/",
    "http://127.0.0.1:3000/a b",
    "",
  ])("blocks %s", (url) => {
    expect(() => assertLoopbackUrl(url, 4317)).toThrow(ValidationError);
  });

  it("blocks Chorus itself, so a preview can never proxy back into Chorus", () => {
    expect(() => assertLoopbackUrl("http://127.0.0.1:4317/", 4317)).toThrow(ValidationError);
    expect(assertLoopbackUrl("http://127.0.0.1:4318/", 4317).port).toBe("4318");
  });
});

describe("PreviewService sessions", () => {
  it("opens a session under a relative proxy base and rejects a non-loopback target", () => {
    const rig = createRig({ ownPort: 4317 });
    const session = rig.service.open({ url: "http://127.0.0.1:5173/app?mode=dark" });

    expect(session).toEqual({
      id: "preview-1",
      targetOrigin: "http://127.0.0.1:5173",
      initialPath: "/app?mode=dark",
      proxyBaseUrl: "/api/preview/preview-1",
      createdAt: "2026-12-07T12:00:00.000Z",
    });
    expect(rig.service.getSession("preview-1")).toEqual(session);

    expect(() => rig.service.open({ url: "http://example.com:80/" })).toThrow(ValidationError);
    expect(rig.service.getSession("missing")).toBeNull();
  });

  it("closes sessions and refuses to hold more than sixteen at once", () => {
    const rig = createRig();
    for (let index = 0; index < 16; index += 1) {
      rig.service.open({ url: `http://127.0.0.1:${5000 + index}/` });
    }
    expect(() => rig.service.open({ url: "http://127.0.0.1:6000/" })).toThrow(ConflictError);

    expect(rig.service.close({ sessionId: "preview-4" })).toEqual({ ok: true });
    expect(rig.service.getSession("preview-4")).toBeNull();
    expect(rig.service.open({ url: "http://127.0.0.1:6000/" }).id).toBe("preview-17");
    expect(() => rig.service.close({ sessionId: "preview-4" })).toThrow(NotFoundError);
  });
});

describe("PreviewService proxy", () => {
  it("forwards the path and query to the loopback target and strips framing blockers", async () => {
    const rig = createRig();
    const session = rig.service.open({ url: "http://127.0.0.1:5173/" });
    rig.answer(
      200,
      {
        "content-type": "text/html; charset=utf-8",
        "x-frame-options": "DENY",
        "content-security-policy": "default-src 'self'; frame-ancestors 'none'",
        "content-length": "999",
      },
      "<h1>Hello Local Preview</h1>",
    );

    const proxied = await rig.service.proxy(session.id, {
      method: "GET",
      path: "/index.html",
      search: "?tab=1",
      headers: { accept: "text/html", cookie: "chorus_preview=secret; preview=1" },
    });

    expect(rig.requests[0]?.url).toBe("http://127.0.0.1:5173/index.html?tab=1");
    expect(rig.requests[0]?.headers.cookie).toBe("preview=1");
    expect(proxied.status).toBe(200);
    expect(proxied.headers["x-frame-options"]).toBeUndefined();
    expect(proxied.headers["content-security-policy"]).toBe("default-src 'self'");
    expect(proxied.headers["x-content-type-options"]).toBe("nosniff");
    expect(proxied.body.toString("utf8")).toBe("<h1>Hello Local Preview</h1>");
  });

  it("rewrites a loopback redirect under the proxy prefix and blocks an external one", async () => {
    const rig = createRig({ ownPort: 4317 });
    const session = rig.service.open({ url: "http://127.0.0.1:5173/" });

    rig.answer(302, { location: "/login?next=%2Fapp" });
    const local = await rig.service.proxy(session.id, {
      method: "GET",
      path: "/",
      search: "",
      headers: {},
    });
    expect(local.status).toBe(302);
    expect(local.headers.location).toBe("/api/preview/preview-1/login?next=%2Fapp");

    rig.answer(302, { location: "http://example.com/steal" });
    await expect(
      rig.service.proxy(session.id, { method: "GET", path: "/", search: "", headers: {} }),
    ).rejects.toThrow("Preview blocked redirect to non-loopback host");

    rig.answer(307, { location: "http://127.0.0.1:4317/api/health" });
    await expect(
      rig.service.proxy(session.id, { method: "GET", path: "/", search: "", headers: {} }),
    ).rejects.toThrow("Preview blocked redirect to non-loopback host");
  });

  it.each([
    ["http://localhost:5173/login?next=%2Fapp", "/api/preview/preview-1/login?next=%2Fapp"],
    ["http://LOCALHOST:5173/", "/api/preview/preview-1/"],
    ["http://[::1]:5173/dash", "/api/preview/preview-1/dash"],
  ])(
    "follows the redirect %s to another loopback spelling of the same server",
    async (location, expected) => {
      const rig = createRig({ ownPort: 4317 });
      const session = rig.service.open({ url: "http://127.0.0.1:5173/" });
      rig.answer(302, { location });

      const proxied = await rig.service.proxy(session.id, {
        method: "GET",
        path: "/",
        search: "",
        headers: {},
      });

      expect(proxied.status).toBe(302);
      expect(proxied.headers.location).toBe(expected);
    },
  );

  it.each([
    ["another loopback port", "http://localhost:3000/"],
    ["a different scheme on the same port", "https://localhost:5173/"],
    ["a LAN host on the same port", "http://192.168.1.20:5173/"],
    ["an external host on the same port", "http://example.com:5173/"],
    ["a lookalike host", "http://localhost.evil.test:5173/"],
  ])("still blocks a redirect to %s", async (_label, location) => {
    const rig = createRig({ ownPort: 4317 });
    const session = rig.service.open({ url: "http://127.0.0.1:5173/" });
    rig.answer(302, { location });

    await expect(
      rig.service.proxy(session.id, { method: "GET", path: "/", search: "", headers: {} }),
    ).rejects.toThrow("Preview blocked redirect to non-loopback host");
  });

  it("blocks a same-port loopback redirect when that port belongs to Chorus", async () => {
    const options: { ownPort?: number } = {};
    const rig = createRig(options);
    const session = rig.service.open({ url: "http://127.0.0.1:5173/" });
    options.ownPort = 5173;
    rig.answer(302, { location: "http://localhost:5173/api/health" });

    await expect(
      rig.service.proxy(session.id, { method: "GET", path: "/", search: "", headers: {} }),
    ).rejects.toThrow("Preview blocked redirect to non-loopback host");
  });

  it("rejects an unknown session with NotFoundError", async () => {
    const rig = createRig();
    await expect(
      rig.service.proxy("missing", { method: "GET", path: "/", search: "", headers: {} }),
    ).rejects.toThrow(NotFoundError);
  });
});

describe("normalizePreviewHeaders", () => {
  it("drops a frame-ancestors-only CSP and keeps the rest of the policy", () => {
    expect(
      normalizePreviewHeaders({
        "content-security-policy": "frame-ancestors 'none'",
        "x-frame-options": "SAMEORIGIN",
      }),
    ).toEqual({ "x-content-type-options": "nosniff" });

    expect(
      normalizePreviewHeaders({
        "content-security-policy-report-only": "script-src 'self'; frame-ancestors *",
      }),
    ).toEqual({
      "content-security-policy-report-only": "script-src 'self'",
      "x-content-type-options": "nosniff",
    });
  });
});

describe("stripChorusCookies", () => {
  it("removes only Chorus's own preview cookie", () => {
    expect(stripChorusCookies({ cookie: "chorus_preview=abc; theme=dark" })).toEqual({
      cookie: "theme=dark",
    });
    expect(stripChorusCookies({ cookie: "chorus_preview=abc" })).toEqual({});
    expect(stripChorusCookies({ cookie: "chorus_preview_iso=abc; theme=dark" })).toEqual({
      cookie: "theme=dark",
    });
    expect(stripChorusCookies({ accept: "*/*" })).toEqual({ accept: "*/*" });
  });
});
