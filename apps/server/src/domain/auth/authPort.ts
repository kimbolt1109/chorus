import type { Device } from "@chorus/core";

export interface PairingCodeResult {
  code: string;
  expiresAt: string;
  urls: string[];
}

export interface PairedDeviceToken {
  device: Device;
  token: string;
}

export interface AuthServicePort {
  readonly sessionToken: string;
  verifyToken(token: string): boolean;
  authenticateToken(token: string): { deviceId: string | null } | null;
  onDeviceRevoked(listener: (deviceId: string) => void): () => void;
  createPairingCode(): PairingCodeResult;
  redeemPairingCode(code: string, deviceName: string): PairedDeviceToken;
  listDevices(): Device[];
  revokeDevice(deviceId: string): { ok: true };
}
