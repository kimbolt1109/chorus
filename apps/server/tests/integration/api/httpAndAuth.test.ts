import { PROTOCOL_VERSION } from "@chorus/core";
import { afterEach, describe, expect, it } from "vitest";

import { openWsClient, startApiTestHarness, type ApiTestHarness } from "./testHarness.js";

describe("HTTP API, pairing, attachments, and static web serving", () => {
  let harness: ApiTestHarness | null = null;

  afterEach(async () => {
    if (harness !== null) {
      await harness.close();
      harness = null;
    }
  });

  it("answers GET /api/health with protocol version", async () => {
    harness = await startApiTestHarness();
    const res = await fetch(`${harness.baseUrl}/api/health`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, protocol: PROTOCOL_VERSION });
  });

  it("pairs a device via POST /api/pair, connects over WS with paired token, and rejects with 4401 after revoke", async () => {
    harness = await startApiTestHarness();
    const { code } = harness.auth.createPairingCode();

    const pairRes = await fetch(`${harness.baseUrl}/api/pair`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: code.toLowerCase().replace("-", ""), deviceName: "My Phone" }),
    });
    expect(pairRes.status).toBe(200);
    const paired = (await pairRes.json()) as {
      device: { id: string; name: string };
      token: string;
    };
    expect(paired.device.name).toBe("My Phone");
    expect(paired.token.length).toBeGreaterThan(20);

    // Connect WS with paired token and call devices.list.
    const client = await openWsClient(
      `${harness.wsBaseUrl}/ws?token=${encodeURIComponent(paired.token)}`,
    );
    client.send({ t: "req", id: 1, method: "devices.list", params: {} });
    const listRes = await client.nextFrame();
    expect(listRes).toMatchObject({
      t: "res",
      id: 1,
      ok: true,
      result: [expect.objectContaining({ id: paired.device.id, name: "My Phone" })],
    });

    // Revoke the device via RPC.
    client.send({
      t: "req",
      id: 2,
      method: "devices.revoke",
      params: { deviceId: paired.device.id },
    });
    expect(await client.nextFrame()).toEqual({ t: "res", id: 2, ok: true, result: { ok: true } });
    expect((await client.waitForClose()).code).toBe(4401);
    await client.close();

    // Reconnecting with the revoked device token closes with 4401.
    const rejected = await openWsClient(
      `${harness.wsBaseUrl}/ws?token=${encodeURIComponent(paired.token)}`,
    );
    const closed = await rejected.waitForClose();
    expect(closed.code).toBe(4401);
  });

  it("rate-limits POST /api/pair and enforces the 64 KiB body cap", async () => {
    harness = await startApiTestHarness({
      pairRateLimit: { maxAttempts: 2, windowMs: 60_000 },
    });

    const first = await fetch(`${harness.baseUrl}/api/pair`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: "BAD-ONE", deviceName: "Phone" }),
    });
    expect(first.status).toBe(400);

    const tooLarge = await fetch(`${harness.baseUrl}/api/pair`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: "ABC-DEF", deviceName: "x".repeat(70 * 1024) }),
    });
    expect(tooLarge.status).toBe(413);

    const limited = await fetch(`${harness.baseUrl}/api/pair`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: "ABC-DEF", deviceName: "Phone" }),
    });
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBeTruthy();
  });

  it.each([
    ["shot.png", "image/png", "inline"],
    ["photo.jpg", "image/jpeg", "inline"],
    ["drawing.svg", "image/svg+xml", "attachment"],
    ["page.html", "text/html", "attachment"],
    ["paper.pdf", "application/pdf", "attachment"],
    ["notes.txt", "text/plain", "attachment"],
    ["화면 캡처.png", "image/png", "inline"],
    ["it's (1).png", "image/png", "inline"],
  ])("serves %s so that nothing in it can run as a page", async (name, mimeType, disposition) => {
    harness = await startApiTestHarness();
    const authorization = `Bearer ${harness.sessionToken}`;
    const upload = await fetch(`${harness.baseUrl}/api/attachments`, {
      method: "POST",
      headers: {
        authorization,
        "content-type": mimeType,
        "x-filename": encodeURIComponent(name),
      },
      body: "<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>",
    });
    const { id } = (await upload.json()) as { id: string };

    const download = await fetch(`${harness.baseUrl}/api/attachments/${id}`, {
      headers: { authorization },
    });

    expect(download.status).toBe(200);
    expect(download.headers.get("content-type")).toBe(mimeType);
    expect(download.headers.get("content-security-policy")).toBe(
      "sandbox; default-src 'none'; style-src 'unsafe-inline'",
    );
    expect(download.headers.get("x-content-type-options")).toBe("nosniff");
    const [shown, ...parameters] = (download.headers.get("content-disposition") ?? "").split("; ");
    expect(shown).toBe(disposition);
    const encoded = parameters.find((entry) => entry.startsWith("filename*=UTF-8''")) ?? "";
    expect(encoded.slice("filename*=UTF-8''".length)).toMatch(/^[\w%.~-]+$/);
    expect(decodeURIComponent(encoded.slice("filename*=UTF-8''".length))).toBe(name);
  });

  it("still serves a file whose name was cut in the middle of an emoji", async () => {
    harness = await startApiTestHarness();
    const authorization = `Bearer ${harness.sessionToken}`;
    const upload = await fetch(`${harness.baseUrl}/api/attachments`, {
      method: "POST",
      headers: { authorization, "content-type": "application/json" },
      body: JSON.stringify({ name: "a\ud83d", mimeType: "text/plain", base64: "aGk=" }),
    });
    const { id } = (await upload.json()) as { id: string };

    const download = await fetch(`${harness.baseUrl}/api/attachments/${id}`, {
      headers: { authorization },
    });

    expect(await download.text()).toBe("hi");
  });

  it("uploads and downloads attachments (raw binary and JSON base64) with auth and security headers", async () => {
    harness = await startApiTestHarness({ maxAttachmentBytes: 1024 });

    // Unauthenticated upload -> 401.
    const unauth = await fetch(`${harness.baseUrl}/api/attachments`, {
      method: "POST",
      body: "secret",
    });
    expect(unauth.status).toBe(401);

    // Raw binary upload with Bearer auth.
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]);
    const rawUpload = await fetch(`${harness.baseUrl}/api/attachments`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${harness.sessionToken}`,
        "content-type": "image/png",
        "x-filename": encodeURIComponent("screen shot.png"),
      },
      body: pngBytes,
    });
    expect(rawUpload.status).toBe(201);
    const savedPng = (await rawUpload.json()) as {
      id: string;
      kind: string;
      name: string;
      mime: string;
      bytes: number;
    };
    expect(savedPng).toMatchObject({
      kind: "image",
      name: "screen shot.png",
      mime: "image/png",
      bytes: pngBytes.byteLength,
    });

    // Download with ?token= query param.
    const download = await fetch(
      `${harness.baseUrl}/api/attachments/${savedPng.id}?token=${harness.sessionToken}`,
    );
    expect(download.status).toBe(200);
    expect(download.headers.get("content-type")).toBe("image/png");
    expect(download.headers.get("x-content-type-options")).toBe("nosniff");
    expect(new Uint8Array(await download.arrayBuffer())).toEqual(pngBytes);

    // JSON base64 upload.
    const jsonUpload = await fetch(`${harness.baseUrl}/api/attachments`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${harness.sessionToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        name: "notes.txt",
        mimeType: "text/plain",
        base64: Buffer.from("hello chorus", "utf8").toString("base64"),
      }),
    });
    expect(jsonUpload.status).toBe(201);
    const savedTxt = (await jsonUpload.json()) as { id: string; kind: string };
    expect(savedTxt.kind).toBe("file");

    const txtDownload = await fetch(`${harness.baseUrl}/api/attachments/${savedTxt.id}`, {
      headers: { authorization: `Bearer ${harness.sessionToken}` },
    });
    expect(await txtDownload.text()).toBe("hello chorus");

    // Oversized upload -> 413.
    const oversized = await fetch(`${harness.baseUrl}/api/attachments`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${harness.sessionToken}`,
        "content-type": "application/octet-stream",
      },
      body: new Uint8Array(2048),
    });
    expect(oversized.status).toBe(413);

    // Missing attachment -> 404.
    const missing = await fetch(`${harness.baseUrl}/api/attachments/does-not-exist`, {
      headers: { authorization: `Bearer ${harness.sessionToken}` },
    });
    expect(missing.status).toBe(404);
  });

  it("serves static web assets and SPA index.html fallback while blocking traversal", async () => {
    harness = await startApiTestHarness({ withStaticSite: true });

    const assetRes = await fetch(`${harness.baseUrl}/assets/bundle-123.js`);
    expect(assetRes.status).toBe(200);
    expect(assetRes.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(await assetRes.text()).toContain("export const ok = true;");

    const spaRes = await fetch(`${harness.baseUrl}/t/thread-42`);
    expect(spaRes.status).toBe(200);
    expect(spaRes.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(await spaRes.text()).toContain("<title>Chorus</title>");

    const missingAsset = await fetch(`${harness.baseUrl}/assets/nope.js`);
    expect(missingAsset.status).toBe(404);

    // Encoded slash and backslash traversal must never read parent files or fall back to SPA.
    const traversalSlash = await fetch(`${harness.baseUrl}/..%2fdata%2fsecret`);
    expect(traversalSlash.status).toBe(404);

    const traversalBackslash = await fetch(`${harness.baseUrl}/..%5cdata%5csecret`);
    expect(traversalBackslash.status).toBe(404);
  });
});
