import type { Device, DevicePermissions } from "@chorus/core";

export interface PairingCodeResult {
  code: string;
  expiresAt: string;
  urls: string[];
  /** What the device that redeems this code may do. */
  permissions: DevicePermissions;
}

export interface PairedDeviceToken {
  device: Device;
  token: string;
}

/** Who is calling: the host (`deviceId` null) or a paired device with the permissions it holds. */
export interface RpcCallerContext {
  deviceId: string | null;
  permissions: DevicePermissions;
  /**
   * Set for a terminal that came in with the key from the invitation. It acts as the host, except
   * that it gets nothing that would still work once its key has ended (api/rpcAccess.ts).
   */
  joined?: true;
}

/** Where a token was sent from. The key for terminals is good on this computer only. */
export type TokenSource = "this-computer" | "network";

/** A request made with the session token or from the host itself; it may always write files. */
export const HOST_CALLER: RpcCallerContext = {
  deviceId: null,
  permissions: { filesystemWrite: true },
};

export interface AuthServicePort {
  readonly sessionToken: string;
  verifyToken(token: string, source?: TokenSource): boolean;
  authenticateToken(token: string, source?: TokenSource): RpcCallerContext | null;
  /** True for the host (`deviceId === null`) or a paired device that has not been revoked. */
  isDeviceActive(deviceId: string | null): boolean;
  /** The device's permissions right now, read from the store rather than a session snapshot. */
  getDevicePermissions(deviceId: string | null): DevicePermissions;
  updateDevicePermissions(deviceId: string, permissions: DevicePermissions): Device;
  onDeviceRevoked(listener: (deviceId: string) => void): () => void;
  /** Called after a device's permissions were stored; `getDevicePermissions` answers the new ones. */
  onDevicePermissionsChanged(listener: (deviceId: string) => void): () => void;
  /**
   * The device that redeems the code gets `permissions`; without them it may write. A new code ends
   * the one before it. A device that has already paired keeps the access it has.
   */
  createPairingCode(permissions?: DevicePermissions): PairingCodeResult;
  redeemPairingCode(code: string, deviceName: string): PairedDeviceToken;
  listDevices(): Device[];
  revokeDevice(deviceId: string): { ok: true };
}
