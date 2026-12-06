import { useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from "react";

import { useConnectionState } from "@/features/sync/useConnectionState";
import { Button } from "@/ui/controls/Button";
import { Kbd } from "@/ui/controls/Kbd";
import { Dialog } from "@/ui/overlays/Dialog";

import "./CreationDialog.css";

export function CreationDialog<Result>({
  title,
  description,
  submitLabel,
  pendingLabel,
  canSubmit,
  children,
  create,
  onCreated,
  close,
}: {
  title: string;
  description?: string;
  submitLabel: string;
  pendingLabel: string;
  canSubmit: boolean;
  children?: ReactNode;
  create(): Promise<Result>;
  onCreated(result: Result): void;
  close(): void;
}) {
  const connection = useConnectionState();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const active = useRef(false);
  const submitting = useRef(false);
  const id = useId();
  const ready = canSubmit && connection === "open";

  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setError(undefined);
    try {
      const result = await create();
      if (active.current) {
        onCreated(result);
        close();
      }
    } catch (cause) {
      if (active.current) setError(cause instanceof Error ? cause.message : "The request failed.");
    } finally {
      submitting.current = false;
      if (active.current) setBusy(false);
    }
  }

  return (
    <Dialog
      title={title}
      description={description}
      onDismiss={close}
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            {busy ? "Close" : "Cancel"}
            <Kbd keys="Esc" />
          </Button>
          <Button
            form={id}
            type="submit"
            variant="primary"
            icon="plus"
            loading={busy}
            loadingLabel={pendingLabel}
            disabled={!ready}
          >
            {submitLabel}
          </Button>
        </>
      }
    >
      {children && (
        <form
          id={id}
          className="stack"
          aria-busy={busy || undefined}
          onSubmit={submit}
          onChange={() => setError(undefined)}
        >
          <fieldset className="stack creation-fields" disabled={busy}>
            {children}
          </fieldset>
          {error && (
            <p className="field__error" role="alert">
              {error}
            </p>
          )}
        </form>
      )}
    </Dialog>
  );
}
