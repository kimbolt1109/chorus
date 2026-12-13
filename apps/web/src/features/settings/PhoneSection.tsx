import type { Preferences } from "@chorus/core";
import { useEffect, useId, useState } from "react";

import { useRpc } from "@/features/sync/useRpc";
import { Button } from "@/ui/controls/Button";
import { Input } from "@/ui/controls/Input";
import { Switch } from "@/ui/controls/Switch";
import { Icon } from "@/ui/icons/Icon";
import { useToast } from "@/ui/overlays/useToast";

import { PairedDevices } from "./PairedDevices";
import { formatCountdown, isLoopbackUrl, pairingLink, phoneUrl } from "./phoneLink";
import { QrCode } from "./QrCode";
import { validateIntInRange } from "./settingsModel";

interface PairingCode {
  code: string;
  expiresAt: string;
  urls: string[];
}

/**
 * Use Uriel from a phone: one button turns phone access on and shows a code to scan, with plain
 * help for when Windows or the Wi-Fi blocks the phone. The phones already paired are listed
 * below; the address Uriel listens on stays under Advanced.
 */
export function PhoneSection({
  remote,
  savingRemote,
  onSaveRemote,
}: {
  remote: Preferences["remote"];
  savingRemote: boolean;
  onSaveRemote(next: Preferences["remote"]): Promise<string | null>;
}) {
  const { client } = useRpc();
  const toast = useToast();
  const ids = useId();

  const [hostDraft, setHostDraft] = useState(remote.host);
  const [portDraft, setPortDraft] = useState(String(remote.port));
  const [hostError, setHostError] = useState<string | undefined>(undefined);
  const [portError, setPortError] = useState<string | undefined>(undefined);
  const [serverError, setServerError] = useState<string | null>(null);
  const [advancedOpen, setAdvancedOpen] = useState(false);

  const [code, setCode] = useState<PairingCode | null>(null);
  const [creating, setCreating] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    setHostDraft(remote.host);
    setHostError(undefined);
  }, [remote.host]);

  useEffect(() => {
    setPortDraft(String(remote.port));
    setPortError(undefined);
  }, [remote.port]);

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

  async function setPhoneAccess(enabled: boolean) {
    setServerError(null);
    const err = await onSaveRemote({ ...remote, enabled });
    if (err !== null) {
      setServerError(err);
      return false;
    }
    if (!enabled) setCode(null);
    return true;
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

  /** Turns phone access on when it is off, then shows a fresh code to scan. */
  async function connectPhone() {
    if (!remote.enabled) {
      setConnecting(true);
      const turnedOn = await setPhoneAccess(true);
      setConnecting(false);
      if (!turnedOn) return;
    }
    await createCode();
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

  const url = code === null ? null : phoneUrl(code.urls);
  const link = code === null || url === null ? null : pairingLink(url, code.code);
  const countdown = code === null ? null : formatCountdown(code.expiresAt, now);
  const networkDirty = hostDraft.trim() !== remote.host || portDraft.trim() !== String(remote.port);
  const busy = connecting || creating || savingRemote;

  return (
    <div className="set-stack">
      <div className="pair-offer" role="group" aria-label="Pair a device">
        {code === null || link === null || url === null ? (
          <>
            <div className="pair-offer__main">
              <div>
                <div className="setting__label">
                  {remote.enabled ? "Phone access is on" : "Connect a phone"}
                </div>
                <div className="setting__help">
                  {remote.enabled
                    ? "Show a pairing code, then scan it with your phone's camera."
                    : "Turns on phone access over your Wi-Fi and shows a code to scan with your phone's camera."}
                </div>
              </div>
            </div>
            <div className="pair-offer__actions">
              <Button
                variant="primary"
                icon="plus"
                loading={connecting || creating}
                loadingLabel={connecting ? "Turning on…" : "Creating…"}
                disabled={busy}
                onClick={() => void connectPhone()}
              >
                {remote.enabled ? "New pairing code" : "Connect a phone"}
              </Button>
              {remote.enabled && (
                <Button variant="ghost" disabled={busy} onClick={() => void setPhoneAccess(false)}>
                  Turn off phone access
                </Button>
              )}
            </div>
          </>
        ) : (
          <div className="phone-pair">
            <QrCode value={link} label="Pairing link for your phone, as a QR code" />
            <div className="pair-offer__main">
              <ol className="phone-steps">
                <li>Open your phone&apos;s camera and point it at the code.</li>
                <li>
                  Or open{" "}
                  <a className="mono" href={link} target="_blank" rel="noopener noreferrer">
                    {url}
                  </a>{" "}
                  on the phone and enter this code:
                </li>
              </ol>
              <div className="pair-offer__row">
                <span className="pair-offer__code mono">{code.code}</span>
                {countdown !== null && countdown !== "" && (
                  <span className="pair-offer__expiry num">
                    <Icon name="clock" size="sm" />
                    <span>{countdown}</span>
                  </span>
                )}
              </div>
              {isLoopbackUrl(url) && (
                <div className="notice notice--warning" role="status">
                  <Icon name="alert-triangle" />
                  <p>
                    This address only works on this computer. Set the address Uriel listens on under
                    Advanced to reach it from a phone.
                  </p>
                </div>
              )}
              <div className="phone-actions">
                <Button icon="copy" disabled={busy} onClick={() => void copyText(link, "Link")}>
                  Copy link
                </Button>
                <Button
                  icon="copy"
                  disabled={busy}
                  onClick={() => void copyText(code.code, "Pairing code")}
                >
                  Copy code
                </Button>
                <Button
                  variant="ghost"
                  loading={creating}
                  loadingLabel="Creating…"
                  disabled={busy}
                  onClick={() => void createCode()}
                >
                  New pairing code
                </Button>
                {remote.enabled && (
                  <Button
                    variant="ghost"
                    disabled={busy}
                    onClick={() => void setPhoneAccess(false)}
                  >
                    Turn off phone access
                  </Button>
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      {serverError && (
        <div className="notice notice--danger" role="alert">
          <Icon name="circle-x" />
          <p>{serverError}</p>
        </div>
      )}

      <div className="prefs">
        <div className="pref pref--single">
          <div>
            <div className="setting__label">If the phone cannot open Uriel</div>
            <ul className="phone-help">
              <li>Keep the phone on the same Wi-Fi as this computer.</li>
              <li>
                The first time, Windows asks whether Uriel may use the network. Tick both private
                and public networks, then choose Allow. A Wi-Fi that Windows calls Public needs the
                public box.
              </li>
              <li>
                Missed that question? Open Windows Security, then Firewall &amp; network protection,
                then Allow an app through firewall, and allow Node.js on public networks.
              </li>
              <li>
                Away from home? Install Tailscale on both devices and open the Tailscale address
                instead.
              </li>
            </ul>
          </div>
        </div>
      </div>

      <PairedDevices />

      <div>
        <button
          type="button"
          className="btn btn--ghost btn--mini"
          aria-expanded={advancedOpen}
          aria-controls={`${ids}-advanced`}
          onClick={() => setAdvancedOpen((open) => !open)}
        >
          <span className="btn__icon">
            <Icon name={advancedOpen ? "chevron-down" : "chevron-right"} />
          </span>
          Advanced
        </button>
      </div>
      {advancedOpen && (
        <div className="prefs" id={`${ids}-advanced`}>
          <div className="pref pref--single">
            <Switch
              label="Phone access"
              description="Listen beyond this computer, on your Wi-Fi or Tailscale."
              checked={remote.enabled}
              disabled={busy}
              onChange={(enabled) => void setPhoneAccess(enabled)}
            />
          </div>
          <div className="pref pref--network">
            <Input
              label="Host"
              mono
              value={hostDraft}
              error={hostError}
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
        </div>
      )}
    </div>
  );
}
