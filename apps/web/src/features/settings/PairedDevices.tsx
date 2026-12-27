import type { Device } from "@chorus/core";
import { useCallback, useEffect, useState } from "react";

import { useConnectionState } from "@/features/sync/useConnectionState";
import { useRpc } from "@/features/sync/useRpc";
import { Button } from "@/ui/controls/Button";
import { Switch } from "@/ui/controls/Switch";
import { Icon } from "@/ui/icons/Icon";
import { Dialog } from "@/ui/overlays/Dialog";
import { useToast } from "@/ui/overlays/useToast";

/**
 * The phones and browsers paired with Uriel: whether each may edit files, and revoking one.
 * Reads the list again for each new `pairingCode`, since a phone may have used the last one.
 */
export function PairedDevices({ pairingCode }: { pairingCode: string | null }) {
  const { client } = useRpc();
  const connection = useConnectionState();
  const toast = useToast();

  const [devices, setDevices] = useState<Device[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [confirmDevice, setConfirmDevice] = useState<Device | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [savingPermissionsId, setSavingPermissionsId] = useState<string | null>(null);

  const loadDevices = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const list = await client.call("devices.list", {});
      setDevices(list);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : "Could not load paired devices.");
    } finally {
      setLoading(false);
    }
  }, [client]);

  useEffect(() => {
    if (connection === "open") void loadDevices();
  }, [connection, loadDevices, pairingCode]);

  async function handleRevoke(device: Device) {
    setRevokingId(device.id);
    try {
      await client.call("devices.revoke", { deviceId: device.id });
      setDevices((current) => current.filter((item) => item.id !== device.id));
      setConfirmDevice(null);
      toast({ kind: "success", title: `${device.name} revoked` });
    } catch (error) {
      toast({
        kind: "danger",
        title: "Could not revoke device",
        message: error instanceof Error ? error.message : "Try again.",
      });
    } finally {
      setRevokingId(null);
    }
  }

  async function handlePermissions(device: Device, filesystemWrite: boolean) {
    setSavingPermissionsId(device.id);
    try {
      const updated = await client.call("devices.updatePermissions", {
        deviceId: device.id,
        permissions: { ...device.permissions, filesystemWrite },
      });
      setDevices((current) => current.map((item) => (item.id === updated.id ? updated : item)));
    } catch (error) {
      toast({
        kind: "danger",
        title: "Could not change device permissions",
        message: error instanceof Error ? error.message : "Try again.",
      });
    } finally {
      setSavingPermissionsId(null);
    }
  }

  return (
    <>
      <div className="prefs">
        <div className="pref pref--head">
          <span className="setting__label">Paired devices</span>
          <span className="faint num">{devices.length}</span>
        </div>

        {loadError !== null ? (
          <div className="pref pref--single">
            <div className="notice notice--danger" role="alert">
              <Icon name="alert-circle" />
              <div className="device-error">
                <p>{loadError}</p>
                <Button variant="secondary" icon="refresh" onClick={() => void loadDevices()}>
                  Retry
                </Button>
              </div>
            </div>
          </div>
        ) : loading && devices.length === 0 ? (
          <div className="pref pref--single">
            <p className="faint">Loading paired devices…</p>
          </div>
        ) : devices.length === 0 ? (
          <div className="pref pref--single">
            <p className="faint">No devices paired yet.</p>
          </div>
        ) : (
          devices.map((device) => (
            <div className="device" key={device.id}>
              <span className="device__icon" aria-hidden="true">
                <DeviceGlyph />
              </span>
              <div className="device__info">
                <div className="device__name">{device.name}</div>
                <div className="faint num device__meta">
                  {device.lastSeenAt === null
                    ? "Never used"
                    : `Last seen ${new Date(device.lastSeenAt).toLocaleDateString()}`}
                </div>
              </div>
              <Switch
                id={device.id + "-filesystem-write"}
                label="Can edit files"
                description="Workspace file writes from this device."
                checked={device.permissions.filesystemWrite}
                disabled={savingPermissionsId === device.id}
                onChange={(filesystemWrite) => void handlePermissions(device, filesystemWrite)}
              />
              <Button
                variant="ghost"
                icon="x"
                loading={revokingId === device.id}
                loadingLabel="Revoking…"
                disabled={revokingId === device.id}
                onClick={() => setConfirmDevice(device)}
              >
                Revoke
              </Button>
            </div>
          ))
        )}
      </div>

      {confirmDevice !== null && (
        <Dialog
          title={`Revoke ${confirmDevice.name}?`}
          description="This device will lose access immediately and will need a new pairing code to reconnect."
          onDismiss={() => {
            if (revokingId === null) setConfirmDevice(null);
          }}
          footer={
            <>
              <Button
                variant="ghost"
                disabled={revokingId !== null}
                onClick={() => setConfirmDevice(null)}
              >
                Cancel
              </Button>
              <Button
                variant="danger-solid"
                loading={revokingId === confirmDevice.id}
                loadingLabel="Revoking…"
                onClick={() => void handleRevoke(confirmDevice)}
              >
                Revoke device
              </Button>
            </>
          }
        />
      )}
    </>
  );
}

function DeviceGlyph() {
  return (
    <svg
      className="icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="7" y="3" width="10" height="18" rx="2" />
      <path d="M11 17.5h2" />
    </svg>
  );
}
