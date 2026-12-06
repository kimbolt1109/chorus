import { useEffect, useState, type FormEvent } from "react";

import { navigate } from "@/features/routing/routes";
import { useRpc } from "@/features/sync/useRpc";
import { saveDeviceToken } from "@/lib/rpc/sessionToken";
import { Button } from "@/ui/controls/Button";
import { Input } from "@/ui/controls/Input";
import { Icon } from "@/ui/icons/Icon";
import { useToast } from "@/ui/overlays/useToast";

import "./Pair.css";

interface PairResponse {
  token?: unknown;
  device?: { name?: unknown };
  error?: { message?: unknown };
}

export function normalizePairingCode(raw: string): string {
  return raw.replace(/[\s-]+/g, "").toUpperCase();
}

export function defaultDeviceName(userAgent = navigator.userAgent): string {
  if (/iPhone/i.test(userAgent)) return "iPhone";
  if (/iPad/i.test(userAgent)) return "iPad";
  if (/Android/i.test(userAgent)) return /Mobile/i.test(userAgent) ? "Phone" : "Tablet";
  if (/Mobile|Phone/i.test(userAgent)) return "Phone";
  if (/Tablet/i.test(userAgent)) return "Tablet";
  return "Browser";
}

async function submitPairing(code: string, deviceName: string): Promise<{ token: string }> {
  if (new URLSearchParams(location.search).has("demo")) {
    if (code === "000000") {
      throw new Error("That pairing code is invalid or expired.");
    }
    return { token: "demo-device-token-" + code.toLowerCase() };
  }

  let response: Response;
  try {
    response = await fetch("/api/pair", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code, deviceName }),
    });
  } catch {
    throw new Error("Could not reach Chorus. Check that both devices are on the same network.");
  }

  let payload: PairResponse | null = null;
  try {
    payload = (await response.json()) as PairResponse;
  } catch {
    payload = null;
  }

  if (!response.ok) {
    const serverMessage =
      typeof payload?.error?.message === "string" && payload.error.message.trim() !== ""
        ? payload.error.message
        : response.status === 429
          ? "Too many pairing attempts. Wait a minute and try again."
          : "Invalid or expired pairing code. Check Settings → Remote access and try again.";
    throw new Error(serverMessage);
  }

  if (typeof payload?.token !== "string" || payload.token.trim() === "") {
    throw new Error("Chorus returned an unexpected pairing response.");
  }
  return { token: payload.token };
}

export function PairView({ code: initialCode }: { code?: string }) {
  const { client } = useRpc();
  const toast = useToast();
  const [code, setCode] = useState(() => (initialCode ? normalizePairingCode(initialCode) : ""));
  const [deviceName, setDeviceName] = useState(() => defaultDeviceName());
  const [codeError, setCodeError] = useState<string | undefined>();
  const [nameError, setNameError] = useState<string | undefined>();
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (initialCode) {
      setCode(normalizePairingCode(initialCode));
      setCodeError(undefined);
    }
  }, [initialCode]);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;

    const normalized = normalizePairingCode(code);
    const trimmedName = deviceName.trim();
    let invalid = false;

    if (normalized.length < 6) {
      setCodeError("Enter the 6-character code from Settings → Remote access.");
      invalid = true;
    } else {
      setCodeError(undefined);
    }

    if (trimmedName === "") {
      setNameError("Give this device a name so you can recognize it later.");
      invalid = true;
    } else {
      setNameError(undefined);
    }

    if (invalid) return;

    setBusy(true);
    setSubmitError(null);
    try {
      const { token } = await submitPairing(normalized, trimmedName);
      saveDeviceToken(token);
      client.setToken(token);
      toast({
        kind: "success",
        title: "Device paired",
        message: `Connected as ${trimmedName}.`,
      });
      navigate("/");
    } catch (error) {
      setSubmitError(
        error instanceof Error ? error.message : "Could not pair this device. Try again.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="pair" aria-labelledby="pair-heading">
      <div className="pair__card card">
        <header className="pair__head">
          <span className="pair__icon" aria-hidden="true">
            <Icon name="smartphone" size="lg" />
          </span>
          <div>
            <h2 id="pair-heading" className="pair__title">
              Pair this device
            </h2>
            <p className="pair__desc">
              Use the 6-character code shown in Chorus under Settings → Remote access.
            </p>
          </div>
        </header>

        <form className="pair__form stack" onSubmit={(event) => void onSubmit(event)} noValidate>
          <Input
            label="Pairing code"
            name="code"
            mono
            required
            autoComplete="one-time-code"
            autoCapitalize="characters"
            spellCheck={false}
            placeholder="ABC 123"
            help="Spaces and dashes are ignored; you can paste directly."
            error={codeError}
            className="pair__code-input"
            value={code}
            disabled={busy}
            onChange={(event) => {
              setCode(event.target.value);
              if (codeError) setCodeError(undefined);
              if (submitError) setSubmitError(null);
            }}
          />

          <Input
            label="Device name"
            name="deviceName"
            required
            autoComplete="off"
            placeholder="Phone"
            help="Shown in your paired devices list."
            error={nameError}
            value={deviceName}
            disabled={busy}
            onChange={(event) => {
              setDeviceName(event.target.value);
              if (nameError) setNameError(undefined);
              if (submitError) setSubmitError(null);
            }}
          />

          {submitError && (
            <div className="notice notice--danger" role="alert">
              <Icon name="alert-circle" />
              <p>{submitError}</p>
            </div>
          )}

          <Button
            type="submit"
            variant="primary"
            size="lg"
            block
            loading={busy}
            loadingLabel="Pairing…"
          >
            Pair device
          </Button>
        </form>
      </div>
    </section>
  );
}
