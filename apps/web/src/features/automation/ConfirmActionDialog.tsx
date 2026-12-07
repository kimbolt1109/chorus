import { useState } from "react";

import { Button } from "@/ui/controls/Button";
import { Dialog } from "@/ui/overlays/Dialog";

/** One confirmation dialog for destructive automation actions. */
export function ConfirmActionDialog({
  title,
  description,
  confirmLabel,
  onConfirm,
  close,
}: {
  title: string;
  description: string;
  confirmLabel: string;
  onConfirm(): Promise<void>;
  close(): void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function confirm(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      await onConfirm();
      close();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={title}
      description={description}
      onDismiss={close}
      footer={
        <>
          <Button onClick={close} disabled={busy}>
            Cancel
          </Button>
          <Button variant="danger-solid" onClick={() => void confirm()} loading={busy}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      {error !== null && (
        <div className="notice notice--danger" role="alert">
          <p>{error}</p>
        </div>
      )}
    </Dialog>
  );
}
