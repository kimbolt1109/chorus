import type { BackendCli, BackendView } from "@chorus/core";
import { useState, type FormEvent } from "react";

import { useRpc } from "@/features/sync/useRpc";
import { Button } from "@/ui/controls/Button";
import { Input } from "@/ui/controls/Input";
import { Select } from "@/ui/controls/Select";
import { Dialog } from "@/ui/overlays/Dialog";
import { useToast } from "@/ui/overlays/useToast";

import {
  backendFormValues,
  CLI_OPTION_FIELDS,
  draftFromValues,
  emptyBackendFormValues,
  OPTION_SPECS,
  type BackendFormValues,
  type OptionField,
} from "./backendsModel";

type FormField = "name" | "baseUrl" | "modelName" | "authToken" | "maxContextLength";

/**
 * Add or edit a saved backend. `backends.save` gets the draft; an empty token on edit keeps the
 * stored one. The token typed here is sent once and never echoed back by the server.
 */
export function BackendFormDialog({
  cli,
  cliName,
  backend,
  onClose,
  onSaved,
}: {
  cli: BackendCli;
  cliName: string;
  backend?: BackendView;
  onClose(): void;
  onSaved(saved: BackendView): void;
}) {
  const { client } = useRpc();
  const toast = useToast();
  const [values, setValues] = useState<BackendFormValues>(() =>
    backend === undefined ? emptyBackendFormValues(cli) : backendFormValues(backend),
  );
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<FormField, string>>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const editing = backend !== undefined;

  function update(patch: Partial<Omit<BackendFormValues, "options">>) {
    setValues((current) => ({ ...current, ...patch }));
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const result = draftFromValues(cli, values);
    if (!result.ok) {
      setFieldErrors({ [result.field]: result.message } as Partial<Record<FormField, string>>);
      setFormError(null);
      return;
    }
    setFieldErrors({});
    setSaving(true);
    setFormError(null);
    try {
      const saved = await client.call("backends.save", {
        cli,
        ...(backend === undefined ? {} : { id: backend.id }),
        draft: result.draft,
      });
      toast({ kind: "success", title: editing ? `Saved ${saved.name}` : `Added ${saved.name}` });
      onSaved(saved);
    } catch (failure) {
      setFormError(failure instanceof Error ? failure.message : "Could not save the backend.");
    } finally {
      setSaving(false);
    }
  }

  const optionFields: readonly OptionField[] = CLI_OPTION_FIELDS[cli];

  return (
    <Dialog
      title={editing ? "Edit backend" : "Add backend"}
      description={`Saved for ${cliName}. Uriel keeps the token encrypted and shows only its end.`}
      onDismiss={() => {
        if (!saving) onClose();
      }}
      footer={
        <>
          <Button variant="ghost" disabled={saving} onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            form="backend-form"
            variant="primary"
            loading={saving}
            loadingLabel="Saving…"
          >
            Save backend
          </Button>
        </>
      }
    >
      <form id="backend-form" className="stack" onSubmit={(event) => void handleSubmit(event)}>
        <Input
          label="Name"
          placeholder="GLM 5.2 on Z.ai"
          value={values.name}
          error={fieldErrors.name}
          onChange={(event) => update({ name: event.target.value })}
        />
        <Input
          label="Base URL"
          mono
          placeholder="https://api.example.com/v1"
          value={values.baseUrl}
          error={fieldErrors.baseUrl}
          onChange={(event) => update({ baseUrl: event.target.value })}
        />
        <Input
          label="Model"
          mono
          placeholder="model-name"
          value={values.modelName}
          error={fieldErrors.modelName}
          onChange={(event) => update({ modelName: event.target.value })}
        />
        <Input
          label="Token"
          type="password"
          autoComplete="off"
          mono
          placeholder={editing ? "Leave empty to keep the saved token" : "Paste the token"}
          value={values.authToken}
          error={fieldErrors.authToken}
          onChange={(event) => update({ authToken: event.target.value })}
        />
        <Input
          label="Max context (tokens)"
          inputMode="numeric"
          placeholder="Not set"
          value={values.maxContext}
          error={fieldErrors.maxContextLength}
          onChange={(event) => update({ maxContext: event.target.value })}
        />
        {optionFields.map((field) => (
          <Select
            key={field}
            label={OPTION_SPECS[field].label}
            value={values.options[field]}
            onChange={(event) =>
              setValues((current) => ({
                ...current,
                options: { ...current.options, [field]: event.target.value },
              }))
            }
          >
            {OPTION_SPECS[field].choices.map((choice) => (
              <option key={choice.value} value={choice.value}>
                {choice.label}
              </option>
            ))}
          </Select>
        ))}
        {formError !== null && (
          <p className="set-form-error" role="alert">
            {formError}
          </p>
        )}
      </form>
    </Dialog>
  );
}
