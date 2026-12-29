import { NotFoundError, ValidationError } from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";

import type { Store } from "@/domain/persistence/store.js";

import { createStepClock, memoryBackend } from "@tests/support/backends.js";

import { AuthService } from "./authService.js";

const RawStoredDeviceSchema = z.array(z.record(z.string(), z.unknown()));

describe("AuthService", () => {
  const backend = memoryBackend();
  let store: Store;
  let nowMs: number;
  let nextIdNum: number;

  function makeService(overrides?: {
    sessionToken?: string;
    codeTtlMs?: number;
    lastSeenThrottleMs?: number;
    pairingUrls?: () => string[];
  }): AuthService {
    return new AuthService({
      store,
      sessionToken: overrides?.sessionToken ?? "session-secret-token",
      clock: () => new Date(nowMs).toISOString(),
      newId: () => `dev-${nextIdNum++}`,
      pairingUrls: overrides?.pairingUrls ?? (() => ["http://192.168.1.10:4317"]),
      codeTtlMs: overrides?.codeTtlMs,
      lastSeenThrottleMs: overrides?.lastSeenThrottleMs,
    });
  }

  beforeEach(() => {
    nowMs = Date.UTC(2026, 11, 6, 12, 0, 0);
    nextIdNum = 1;
    store = backend.open(createStepClock());
  });

  afterEach(() => {
    backend.dispose();
  });

  it("verifies the session token and rejects empty or wrong tokens", () => {
    const auth = makeService();
    expect(auth.verifyToken("session-secret-token")).toBe(true);
    expect(auth.verifyToken("")).toBe(false);
    expect(auth.verifyToken("session-secret-toke")).toBe(false);
    expect(auth.verifyToken("session-secret-token-extra")).toBe(false);
  });

  it("creates human-friendly 6-character pairing codes without ambiguous characters", () => {
    const auth = makeService({
      codeTtlMs: 5 * 60 * 1000,
      pairingUrls: () => ["http://10.0.0.2:4317", "http://100.64.0.1:4317"],
    });
    const result = auth.createPairingCode();

    expect(result.code).toMatch(
      /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{3}-[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{3}$/,
    );
    expect(result.expiresAt).toBe(new Date(nowMs + 5 * 60 * 1000).toISOString());
    expect(result.urls).toEqual(["http://10.0.0.2:4317", "http://100.64.0.1:4317"]);
  });

  it("redeems a pairing code case-insensitively without dashes, persists hashed token, and prevents reuse", () => {
    const auth = makeService();
    const { code } = auth.createPairingCode();
    const messyInput = `  ${code.replace("-", " ").toLowerCase()}  `;

    const redeemed = auth.redeemPairingCode(messyInput, "  Pixel 9  ");
    expect(redeemed.device).toEqual({
      id: "dev-1",
      name: "Pixel 9",
      createdAt: new Date(nowMs).toISOString(),
      lastSeenAt: null,
      permissions: { filesystemWrite: true },
    });
    expect(redeemed.token.length).toBeGreaterThanOrEqual(32);

    // Code is one-time only.
    expect(() => auth.redeemPairingCode(code, "Second Phone")).toThrow(ValidationError);

    // Raw token is NOT stored in SQLite, only its SHA-256 hex digest.
    const rawStored = store.getValue("auth.devices", RawStoredDeviceSchema);
    expect(rawStored).toHaveLength(1);
    expect(rawStored?.[0]?.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(rawStored?.[0]?.tokenHash).not.toBe(redeemed.token);

    // listDevices never exposes tokenHash.
    const listed = auth.listDevices();
    expect(listed).toEqual([redeemed.device]);
    expect("tokenHash" in (listed[0] as Record<string, unknown>)).toBe(false);
  });

  it("gives a device the access chosen when its code was created", () => {
    const auth = makeService();
    const viewCode = auth.createPairingCode({ filesystemWrite: false });
    expect(viewCode.permissions).toEqual({ filesystemWrite: false });
    const viewer = auth.redeemPairingCode(viewCode.code, "Guest phone");

    const editCode = auth.createPairingCode();
    expect(editCode.permissions).toEqual({ filesystemWrite: true });
    const editor = auth.redeemPairingCode(editCode.code, "My phone");

    expect(viewer.device.permissions).toEqual({ filesystemWrite: false });
    expect(auth.authenticateToken(viewer.token)?.permissions).toEqual({ filesystemWrite: false });
    expect(auth.getDevicePermissions(viewer.device.id)).toEqual({ filesystemWrite: false });
    expect(auth.getDevicePermissions(editor.device.id)).toEqual({ filesystemWrite: true });
  });

  it("ends the code before it when a new one is made, so a phone that scanned it gets no more access", () => {
    const auth = makeService();
    const editCode = auth.createPairingCode();
    const viewCode = auth.createPairingCode({ filesystemWrite: false });

    expect(() => auth.redeemPairingCode(editCode.code, "Phone")).toThrow(ValidationError);
    expect(auth.listDevices()).toEqual([]);

    const { device } = auth.redeemPairingCode(viewCode.code, "Phone");
    expect(device.permissions).toEqual({ filesystemWrite: false });
  });

  it("rejects invalid, empty-device-name, and expired pairing codes", () => {
    const auth = makeService({ codeTtlMs: 60_000 });
    const { code } = auth.createPairingCode();

    expect(() => auth.redeemPairingCode(code, "   ")).toThrow(ValidationError);
    expect(() => auth.redeemPairingCode("ZZZ-ZZZ", "Phone")).toThrow(ValidationError);

    // Still usable after empty-name rejection until expiry.
    nowMs += 60_000;
    expect(() => auth.redeemPairingCode(code, "Phone")).toThrow(ValidationError);
  });

  it("verifies paired device tokens and throttles lastSeenAt updates", () => {
    const auth = makeService({ lastSeenThrottleMs: 30_000 });
    const { code } = auth.createPairingCode();
    const { token } = auth.redeemPairingCode(code, "iPad");

    // First verify sets lastSeenAt immediately.
    nowMs += 5_000;
    const firstSeen = new Date(nowMs).toISOString();
    expect(auth.verifyToken(token)).toBe(true);
    expect(auth.listDevices()[0]?.lastSeenAt).toBe(firstSeen);

    // Within throttle window: lastSeenAt does not change.
    nowMs += 10_000;
    expect(auth.verifyToken(token)).toBe(true);
    expect(auth.listDevices()[0]?.lastSeenAt).toBe(firstSeen);

    // Past throttle window: lastSeenAt updates.
    nowMs += 25_000;
    const secondSeen = new Date(nowMs).toISOString();
    expect(auth.verifyToken(token)).toBe(true);
    expect(auth.listDevices()[0]?.lastSeenAt).toBe(secondSeen);
  });

  it("revokes paired devices and throws NotFoundError for unknown ids", () => {
    const auth = makeService();
    const { code } = auth.createPairingCode();
    const { device, token } = auth.redeemPairingCode(code, "Phone");

    expect(auth.verifyToken(token)).toBe(true);
    expect(auth.revokeDevice(device.id)).toEqual({ ok: true });
    expect(auth.verifyToken(token)).toBe(false);
    expect(auth.listDevices()).toEqual([]);

    expect(() => auth.revokeDevice("missing-id")).toThrow(NotFoundError);
  });

  it("persists file permissions per device and reads them on every call", () => {
    const auth = makeService();
    const { code } = auth.createPairingCode();
    const { device, token } = auth.redeemPairingCode(code, "Laptop");

    expect(auth.authenticateToken(token)).toEqual({
      deviceId: device.id,
      permissions: { filesystemWrite: true },
    });

    const updated = auth.updateDevicePermissions(device.id, { filesystemWrite: false });
    expect(updated.permissions).toEqual({ filesystemWrite: false });
    expect(auth.getDevicePermissions(device.id)).toEqual({ filesystemWrite: false });
    expect(auth.authenticateToken(token)?.permissions).toEqual({ filesystemWrite: false });
    expect(auth.listDevices()[0]?.permissions).toEqual({ filesystemWrite: false });

    // The host session always keeps the write permission.
    expect(auth.getDevicePermissions(null)).toEqual({ filesystemWrite: true });
    expect(() => auth.updateDevicePermissions("missing-id", { filesystemWrite: false })).toThrow(
      NotFoundError,
    );
  });

  it("says which device's permissions changed, once they are stored, until told to stop", () => {
    const auth = makeService();
    const { device } = auth.redeemPairingCode(auth.createPairingCode().code, "Phone");
    const heard: Array<[string, boolean]> = [];
    const stop = auth.onDevicePermissionsChanged((id) => {
      heard.push([id, auth.getDevicePermissions(id).filesystemWrite]);
    });

    auth.updateDevicePermissions(device.id, { filesystemWrite: false });
    stop();
    auth.updateDevicePermissions(device.id, { filesystemWrite: true });

    expect(heard).toEqual([[device.id, false]]);
  });

  it("loads devices persisted before permissions existed with the write permission on", () => {
    const auth = makeService();
    store.transaction((tx) =>
      tx.setValue("auth.devices", [
        {
          id: "legacy-1",
          name: "Old Phone",
          tokenHash: "a".repeat(64),
          createdAt: new Date(nowMs).toISOString(),
          lastSeenAt: null,
        },
      ]),
    );

    expect(auth.listDevices()).toEqual([
      {
        id: "legacy-1",
        name: "Old Phone",
        createdAt: new Date(nowMs).toISOString(),
        lastSeenAt: null,
        permissions: { filesystemWrite: true },
      },
    ]);
    expect(auth.getDevicePermissions("legacy-1")).toEqual({ filesystemWrite: true });
    expect(auth.getDevicePermissions("missing")).toEqual({ filesystemWrite: false });
    expect(auth.isDeviceActive("legacy-1")).toBe(true);
    expect(auth.isDeviceActive("missing")).toBe(false);
    expect(auth.isDeviceActive(null)).toBe(true);
  });
});
