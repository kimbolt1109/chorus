import type { Device, Preferences } from "@chorus/core";
import { useCallback, useEffect, useState } from "react";

import { useConnectionState } from "@/features/sync/useConnectionState";
import { useRpc } from "@/features/sync/useRpc";
import { Button } from "@/ui/controls/Button";
import { Input } from "@/ui/controls/Input";
import { Switch } from "@/ui/controls/Switch";
import { Icon } from "@/ui/icons/Icon";
import { Dialog } from "@/ui/overlays/Dialog";
import { useToast } from "@/ui/overlays/useToast";

import { validateIntInRange } from "./settingsModel";

interface PairingCode {
  code: string;
  expiresAt: string;
  urls: string[];
}

/** Remote access toggle, blur-validated host/port, pairing code countdown + copy, paired devices. */
export function PairingSection({
  remote,
  savingRemote,
  onSaveRemote,
}: {
  remote: Preferences["remote"];
  savingRemote: boolean;
  onSaveRemote(next: Preferences["remote"]): Promise<string | null>;
}) {
  const { client } = useRpc();
  const connection = useConnectionState();
  const toast = useToast();

  const [hostDraft, setHostDraft] = useState(remote.host);
  const [portDraft, setPortDraft] = useState(String(remote.port));
  const [hostError, setHostError] = useState<string | undefined>(undefined);
  const [portError, setPortError] = useState<string | undefined>(undefined);
  const [serverError, setServerError] = useState<string | null>(null);

  const [code, setCode] = useState<PairingCode | null>(null);
  const [creating, setCreating] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  const [devices, setDevices] = useState<Device[]>([]);
  const [loadingDevices, setLoadingDevices] = useState(true);
  const [devicesError, setDevicesError] = useState<string | null>(null);
  const [confirmDevice, setConfirmDevice] = useState<Device | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [savingPermissionsId, setSavingPermissionsId] = useState<string | null>(null);

  useEffect(() => {
    setHostDraft(remote.host);
    setPortDraft(String(remote.port));
    setHostError(undefined);
    setPortError(undefined);
  }, [remote.host, remote.port]);

  const loadDevices = useCallback(async () => {
    setLoadingDevices(true);
    setDevicesError(null);
    try {
      const list = await client.call("devices.list", {});
      setDevices(list);
    } catch (error) {
      setDevicesError(error instanceof Error ? error.message : "Could not load paired devices.");
    } finally {
      setLoadingDevices(false);
    }
  }, [client]);

  useEffect(() => {
    if (connection === "open") void loadDevices();
  }, [connection, loadDevices]);

  useEffect(() => {
    if (code === null) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [code]);

  async function commitNetwork() {
    const trimmedHost = hostDraft.trim();
    const validHost = trimmedHost !== "";
    setHostError(validHost ? undefined : "Host cannot be empty.");
    const portCheck = validateIntInRange(portDraft, 1, 65535, "Port");
    setPortError(portCheck.ok ? undefined : portCheck.error);
    if (!validHost || !portCheck.ok) return;
    const next: Preferences["remote"] = {
      enabled: remote.enabled,
      host: trimmedHost,
      port: portCheck.value,
    };
    if (next.host === remote.host && next.port === remote.port) return;
    setServerError(null);
    const err = await onSaveRemote(next);
    if (err !== null) setServerError(err);
  }

  async function handleToggle(enabled: boolean) {
    setServerError(null);
    const err = await onSaveRemote({ ...remote, enabled });
    if (err !== null) setServerError(err);
  }

  async function createCode() {
    setCreating(true);
    try {
      const result = await client.call("devices.createPairingCode", {});
      setCode(result);
    } catch (error) {
      toast({
        kind: "danger",
        title: "Could not create pairing code",
        message: error instanceof Error ? error.message : "Try again.",
      });
    } finally {
      setCreating(false);
    }
  }

  async function copyText(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast({ kind: "success", title: `${label} copied` });
    } catch (error) {
      toast({
        kind: "danger",
        title: `Could not copy ${label.toLowerCase()}`,
        message: error instanceof Error ? error.message : "Copy it manually instead.",
      });
    }
  }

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

  const countdown = code ? formatCountdown(code.expiresAt, now) : null;
  const networkDirty = hostDraft.trim() !== remote.host || portDraft.trim() !== String(remote.port);

  return (
    <div className="set-stack">
      <div className="prefs">
        <div className="pref pref--single">
          <Switch
            label="Enable remote access"
            description="Listen beyond this computer on your local network or Tailscale."
            checked={remote.enabled}
            disabled={savingRemote}
            onChange={(enabled) => void handleToggle(enabled)}
          />
        </div>

        <div className="pref pref--network">
          <Input
            label="Host"
            mono
            value={hostDraft}
            error={hostError}
            disabled={savingRemote}
            onChange={(event) => {
              setHostDraft(event.target.value);
              if (hostError) setHostError(undefined);
            }}
            onBlur={() => void commitNetwork()}
          />
          <Input
            label="Port"
            mono
            inputMode="numeric"
            value={portDraft}
            error={portError}
            disabled={savingRemote}
            onChange={(event) => {
              setPortDraft(event.target.value);
              if (portError) setPortError(undefined);
            }}
            onBlur={() => void commitNetwork()}
          />
          <div className="pref__save">
            <Button
              variant="secondary"
              loading={savingRemote}
              loadingLabel="Saving…"
              disabled={savingRemote || !networkDirty}
              onClick={() => void commitNetwork()}
            >
              Save
            </Button>
          </div>
        </div>

        {serverError && (
          <div className="pref pref--single">
            <div className="notice notice--danger" role="alert">
              <Icon name="circle-x" />
              <p>{serverError}</p>
            </div>
          </div>
        )}
      </div>

      <div className="pair-offer" role="group" aria-label="Pair a device">
        <div className="pair-offer__main">
          <div>
            <div className="setting__label">Pairing code</div>
            <div className="setting__help">
              Enter a one-time code on your phone or another browser to pair it with this computer.
            </div>
          </div>
          <div className="pair-offer__row">
            <span className="pair-offer__code mono">{code?.code ?? "— — —"}</span>
            {countdown !== null && (
              <span className="pair-offer__expiry num">
                <Icon name="clock" size="sm" />
                <span>{countdown}</span>
              </span>
            )}
          </div>
          {code !== null && code.urls.length > 0 && (
            <ul className="pair-offer__urls">
              {code.urls.map((url) => (
                <li className="pair-offer__url-item" key={url}>
                  <a className="mono" href={url} target="_blank" rel="noopener noreferrer">
                    {url}
                  </a>
                  <Button
                    variant="ghost"
                    icon="copy"
                    onClick={() => void copyText(url, "Pairing URL")}
                  >
                    Copy pairing URL
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="pair-offer__actions">
          <Button
            variant="primary"
            icon="plus"
            loading={creating}
            loadingLabel="Creating…"
            disabled={creating}
            onClick={() => void createCode()}
          >
            New pairing code
          </Button>
          {code !== null && (
            <Button
              icon="copy"
              disabled={creating}
              onClick={() => void copyText(code.code, "Pairing code")}
            >
              Copy code
            </Button>
          )}
        </div>
      </div>

      <div className="prefs">
        <div className="pref pref--head">
          <span className="setting__label">Paired devices</span>
          <span className="faint num">{devices.length}</span>
        </div>

        {devicesError !== null ? (
          <div className="pref pref--single">
            <div className="notice notice--danger" role="alert">
              <Icon name="alert-circle" />
              <div className="device-error">
                <p>{devicesError}</p>
                <Button variant="secondary" icon="refresh" onClick={() => void loadDevices()}>
                  Retry
                </Button>
              </div>
            </div>
          </div>
        ) : loadingDevices ? (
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
    </div>
  );
}

function formatCountdown(expiresAt: string, now: number): string {
  const target = Date.parse(expiresAt);
  if (Number.isNaN(target)) return "";
  const remaining = Math.floor((target - now) / 1000);
  if (remaining <= 0) return "Expired";
  const minutes = Math.floor(remaining / 60);
  const seconds = remaining % 60;
  return `Expires in ${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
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
