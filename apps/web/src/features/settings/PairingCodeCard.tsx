import type { RpcResult } from "@chorus/core";
import { useEffect, useState } from "react";

import { Button } from "@/ui/controls/Button";
import { Icon } from "@/ui/icons/Icon";
import { useToast } from "@/ui/overlays/useToast";

import { PhoneAccessChoice } from "./PhoneAccessChoice";
import {
  formatCountdown,
  isLoopbackUrl,
  isUnencryptedLink,
  looksLikeTailscaleUrl,
  pairingLink,
} from "./phoneLink";
import { QrCode } from "./QrCode";

export type PairingCode = RpcResult<"devices.createPairingCode">;

/** The code to scan, how safe its link is, and what the phone that uses it may do. */
export function PairingCodeCard({
  code,
  url,
  busy,
  creating,
  onChooseUrl,
  onNewCode,
  onTurnOff,
}: {
  code: PairingCode;
  url: string;
  busy: boolean;
  creating: boolean;
  onChooseUrl(url: string): void;
  onNewCode(canEdit: boolean): void;
  /** Left out while phone access is off. */
  onTurnOff?: () => void;
}) {
  const toast = useToast();
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [code]);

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

  const link = pairingLink(url, code.code);
  const countdown = formatCountdown(code.expiresAt, now);
  const canEdit = code.permissions.filesystemWrite;
  const unencrypted = isUnencryptedLink(url);
  const tailscale = looksLikeTailscaleUrl(url);
  const otherUrls = code.urls.filter((other) => other !== url && !isLoopbackUrl(other));

  return (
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
          {countdown !== "" && (
            <span className="pair-offer__expiry num">
              <Icon name="clock" size="sm" />
              <span>{countdown}</span>
            </span>
          )}
        </div>
        <PhoneAccessChoice canEdit={canEdit} disabled={busy} onChange={onNewCode} />
        <p className="setting__help">
          Changing this makes a new code and ends this one. A phone that has already paired keeps
          its access; change that under Paired devices.
        </p>
        {isLoopbackUrl(url) && (
          <div className="notice notice--warning" role="status">
            <Icon name="alert-triangle" />
            <p>
              This address only works on this computer. Set the address Uriel listens on under
              Advanced to reach it from a phone.
            </p>
          </div>
        )}
        {unencrypted && !tailscale && (
          <div className="notice notice--warning" role="status">
            <Icon name="alert-triangle" />
            <p>
              {"This link is not encrypted. On a shared or public Wi-Fi, others can read it and take over the phone's access" +
                (canEdit ? ", which is enough to run commands on this computer" : "") +
                ". Use it only on a Wi-Fi you trust. Anywhere else, use Tailscale on both devices."}
            </p>
          </div>
        )}
        {tailscale && (
          <p className="setting__help">
            {"This looks like a Tailscale address. The phone needs Tailscale too." +
              (unencrypted
                ? " Tailscale encrypts the link. If you do not use Tailscale, others on this network can read it and take over the phone's access."
                : "")}
          </p>
        )}
        {otherUrls.length > 0 && (
          <div className="phone-actions" role="group" aria-label="Other addresses">
            <span className="setting__help">Does it not open? Try another address:</span>
            {otherUrls.map((other) => (
              <Button key={other} variant="ghost" onClick={() => onChooseUrl(other)}>
                {new URL(other).host}
              </Button>
            ))}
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
            onClick={() => onNewCode(canEdit)}
          >
            New pairing code
          </Button>
          {onTurnOff && (
            <Button variant="ghost" disabled={busy} onClick={onTurnOff}>
              Turn off phone access
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
