import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

import {
  DevicePermissionsSchema,
  NotFoundError,
  ValidationError,
  type Device,
  type DevicePermissions,
} from "@chorus/core";
import { z } from "zod";

import type { Store } from "@/domain/persistence/store.js";

import type {
  AuthServicePort,
  PairedDeviceToken,
  PairingCodeResult,
  RpcCallerContext,
} from "./authPort.js";

const DEVICES_KEY = "auth.devices";
const DEFAULT_CODE_TTL_MS = 10 * 60 * 1000;
const DEFAULT_LAST_SEEN_THROTTLE_MS = 60 * 1000;
const MAX_DEVICE_NAME_LENGTH = 120;
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 6;
const TOKEN_BYTES = 32;
const SHA256_BYTES = 32;

const StoredDeviceSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  tokenHash: z.string().regex(/^[0-9a-f]{64}$/),
  createdAt: z.string(),
  lastSeenAt: z.string().nullable(),
  /** Rows written before file permissions existed load with the write permission on. */
  permissions: DevicePermissionsSchema.default({ filesystemWrite: true }),
});
type StoredDevice = z.infer<typeof StoredDeviceSchema>;

const StoredDevicesSchema = z.array(StoredDeviceSchema);

export interface AuthServiceDeps {
  store: Store;
  sessionToken: string;
  clock: () => string;
  newId: () => string;
  pairingUrls: () => string[];
  codeTtlMs?: number;
  lastSeenThrottleMs?: number;
}

interface PendingCode {
  expiresAtMs: number;
}

export class AuthService implements AuthServicePort {
  readonly sessionToken: string;
  private readonly codeTtlMs: number;
  private readonly lastSeenThrottleMs: number;
  private readonly pendingCodes = new Map<string, PendingCode>();
  private readonly revocationListeners = new Set<(deviceId: string) => void>();
  private readonly permissionListeners = new Set<(deviceId: string) => void>();

  constructor(private readonly deps: AuthServiceDeps) {
    this.sessionToken = deps.sessionToken;
    this.codeTtlMs = deps.codeTtlMs ?? DEFAULT_CODE_TTL_MS;
    this.lastSeenThrottleMs = deps.lastSeenThrottleMs ?? DEFAULT_LAST_SEEN_THROTTLE_MS;
  }

  verifyToken(token: string): boolean {
    return this.authenticateToken(token) !== null;
  }

  authenticateToken(token: string): RpcCallerContext | null {
    if (token.length === 0) return null;
    if (this.sessionToken.length > 0 && constantTimeStringEqual(token, this.sessionToken)) {
      return { deviceId: null, permissions: { filesystemWrite: true } };
    }

    const incomingDigest = sha256Digest(token);
    const devices = this.loadDevices();
    let matched: StoredDevice | null = null;

    for (const device of devices) {
      const storedDigest = Buffer.from(device.tokenHash, "hex");
      if (storedDigest.length === SHA256_BYTES && timingSafeEqual(incomingDigest, storedDigest)) {
        matched = device;
      }
    }

    if (matched === null) return null;
    this.touchLastSeen(matched.id, matched.lastSeenAt);
    return { deviceId: matched.id, permissions: matched.permissions };
  }

  isDeviceActive(deviceId: string | null): boolean {
    if (deviceId === null) return true;
    return this.loadDevices().some((entry) => entry.id === deviceId);
  }

  /** Read on every RPC so toggling a device's permission applies without a reconnect. */
  getDevicePermissions(deviceId: string | null): DevicePermissions {
    if (deviceId === null) return { filesystemWrite: true };
    const device = this.loadDevices().find((entry) => entry.id === deviceId);
    return device?.permissions ?? { filesystemWrite: false };
  }

  updateDevicePermissions(deviceId: string, permissions: DevicePermissions): Device {
    const parsed = DevicePermissionsSchema.parse(permissions);
    const updated = this.deps.store.transaction((tx) => {
      const existing = tx.getValue(DEVICES_KEY, StoredDevicesSchema) ?? [];
      const index = existing.findIndex((device) => device.id === deviceId);
      const target = existing[index];
      if (target === undefined) throw new NotFoundError("Device", deviceId);
      const stored: StoredDevice = { ...target, permissions: parsed };
      tx.setValue(
        DEVICES_KEY,
        existing.map((device) => (device.id === deviceId ? stored : device)),
      );
      return stored;
    });
    for (const listener of this.permissionListeners) listener(deviceId);
    return toPublicDevice(updated);
  }

  onDeviceRevoked(listener: (deviceId: string) => void): () => void {
    this.revocationListeners.add(listener);
    return () => this.revocationListeners.delete(listener);
  }

  onDevicePermissionsChanged(listener: (deviceId: string) => void): () => void {
    this.permissionListeners.add(listener);
    return () => this.permissionListeners.delete(listener);
  }

  createPairingCode(): PairingCodeResult {
    const nowMs = parseTimestamp(this.deps.clock());
    this.pruneExpiredCodes(nowMs);

    const normalized = this.mintUniqueCode();
    const expiresAtMs = nowMs + this.codeTtlMs;
    this.pendingCodes.set(normalized, { expiresAtMs });

    return {
      code: `${normalized.slice(0, 3)}-${normalized.slice(3)}`,
      expiresAt: new Date(expiresAtMs).toISOString(),
      urls: this.deps.pairingUrls(),
    };
  }

  redeemPairingCode(code: string, deviceName: string): PairedDeviceToken {
    const trimmedName = deviceName.trim();
    if (trimmedName.length === 0) {
      throw new ValidationError("Device name is required");
    }
    if (trimmedName.length > MAX_DEVICE_NAME_LENGTH) {
      throw new ValidationError(`Device name must be at most ${MAX_DEVICE_NAME_LENGTH} characters`);
    }

    const now = this.deps.clock();
    const nowMs = parseTimestamp(now);
    const normalized = normalizeCode(code);
    if (normalized.length === 0) {
      throw new ValidationError("Invalid or expired pairing code");
    }

    const entry = this.pendingCodes.get(normalized);
    if (entry === undefined) {
      throw new ValidationError("Invalid or expired pairing code");
    }
    this.pendingCodes.delete(normalized);
    if (entry.expiresAtMs <= nowMs) {
      throw new ValidationError("Invalid or expired pairing code");
    }

    const token = randomBytes(TOKEN_BYTES).toString("base64url");
    const stored: StoredDevice = {
      id: this.deps.newId(),
      name: trimmedName,
      tokenHash: sha256Hex(token),
      createdAt: now,
      lastSeenAt: null,
      permissions: { filesystemWrite: true },
    };

    this.deps.store.transaction((tx) => {
      const existing = tx.getValue(DEVICES_KEY, StoredDevicesSchema) ?? [];
      tx.setValue(DEVICES_KEY, [...existing, stored]);
    });

    return { device: toPublicDevice(stored), token };
  }

  listDevices(): Device[] {
    return this.loadDevices().map(toPublicDevice);
  }

  revokeDevice(deviceId: string): { ok: true } {
    this.deps.store.transaction((tx) => {
      const existing = tx.getValue(DEVICES_KEY, StoredDevicesSchema) ?? [];
      const next = existing.filter((device) => device.id !== deviceId);
      if (next.length === existing.length) {
        throw new NotFoundError("Device", deviceId);
      }
      tx.setValue(DEVICES_KEY, next);
    });
    for (const listener of this.revocationListeners) listener(deviceId);
    return { ok: true };
  }

  private loadDevices(): StoredDevice[] {
    return this.deps.store.getValue(DEVICES_KEY, StoredDevicesSchema) ?? [];
  }

  private touchLastSeen(deviceId: string, previousLastSeenAt: string | null): void {
    const now = this.deps.clock();
    if (previousLastSeenAt !== null) {
      const elapsed = parseTimestamp(now) - parseTimestamp(previousLastSeenAt);
      if (elapsed < this.lastSeenThrottleMs) return;
    }

    this.deps.store.transaction((tx) => {
      const existing = tx.getValue(DEVICES_KEY, StoredDevicesSchema) ?? [];
      let changed = false;
      const updated = existing.map((device) => {
        if (device.id !== deviceId) return device;
        changed = true;
        return { ...device, lastSeenAt: now };
      });
      if (changed) tx.setValue(DEVICES_KEY, updated);
    });
  }

  private mintUniqueCode(): string {
    for (let attempt = 0; attempt < 32; attempt += 1) {
      const candidate = generateCode();
      if (!this.pendingCodes.has(candidate)) return candidate;
    }
    return generateCode();
  }

  private pruneExpiredCodes(nowMs: number): void {
    for (const [code, entry] of this.pendingCodes) {
      if (entry.expiresAtMs <= nowMs) this.pendingCodes.delete(code);
    }
  }
}

function generateCode(): string {
  const bytes = randomBytes(CODE_LENGTH);
  let out = "";
  for (let i = 0; i < CODE_LENGTH; i += 1) {
    const byte = bytes[i] ?? 0;
    out += CODE_ALPHABET[byte & 31] ?? "A";
  }
  return out;
}

function normalizeCode(code: string): string {
  return code.replace(/[\s-]+/g, "").toUpperCase();
}

function sha256Digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

function sha256Hex(value: string): string {
  return sha256Digest(value).toString("hex");
}

function constantTimeStringEqual(left: string, right: string): boolean {
  return timingSafeEqual(sha256Digest(left), sha256Digest(right));
}

function parseTimestamp(iso: string): number {
  const parsed = Date.parse(iso);
  return Number.isNaN(parsed) ? Date.now() : parsed;
}

function toPublicDevice(device: StoredDevice): Device {
  return {
    id: device.id,
    name: device.name,
    createdAt: device.createdAt,
    lastSeenAt: device.lastSeenAt,
    permissions: { ...device.permissions },
  };
}
