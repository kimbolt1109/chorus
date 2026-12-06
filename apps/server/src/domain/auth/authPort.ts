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
  createPairingCode(): PairingCodeResult;
  redeemPairingCode(code: string, deviceName: string): PairedDeviceToken;
  listDevices(): Device[];
  revokeDevice(deviceId: string): { ok: true };
}
