import type { ModelPrice } from "@chorus/core";
import { useState } from "react";

import { usePreferences } from "@/features/sync/usePreferences";
import { Button } from "@/ui/controls/Button";
import { Input } from "@/ui/controls/Input";
import { Dialog } from "@/ui/overlays/Dialog";
import { useToast } from "@/ui/overlays/useToast";

import { priceForModel, withModelPrice } from "./usageModel";

/** The per-million-token override for one model, saved through `preferences.update`. */
export function EditPriceDialog({
  model,
  customPrices,
  close,
}: {
  model: string;
  customPrices: Readonly<Record<string, ModelPrice>>;
  close(): void;
}) {
  const { updatePreferences } = usePreferences();
  const toast = useToast();
  const current = priceForModel(model, customPrices);
  const [input, setInput] = useState(String(current.inputPerMillion));
  const [output, setOutput] = useState(String(current.outputPerMillion));
  const [cached, setCached] = useState(String(current.cachedInputPerMillion));
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function save() {
    const price: ModelPrice = {
      inputPerMillion: Number(input),
      outputPerMillion: Number(output),
      cachedInputPerMillion: cached.trim() === "" ? 0 : Number(cached),
    };
    if (
      [price.inputPerMillion, price.outputPerMillion, price.cachedInputPerMillion].some(
        (value) => !Number.isFinite(value) || value < 0,
      )
    ) {
      setError("Enter a price per million tokens, or 0 for a free model.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await updatePreferences({
        customPrices: withModelPrice(customPrices, model, price),
      });
      toast({ kind: "success", title: "Price saved", message: model });
      close();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not save the price.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      title="Edit price"
      description={`API-equivalent USD per million tokens for ${model}. Saved prices replace the built-in defaults everywhere usage is costed.`}
      onDismiss={close}
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button
            variant="primary"
            loading={saving}
            loadingLabel="Saving…"
            onClick={() => void save()}
          >
            Save price
          </Button>
        </>
      }
    >
      <form
        className="usage-price"
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          void save();
        }}
      >
        <Input
          label="Input per million"
          type="number"
          min={0}
          step="0.01"
          mono
          value={input}
          onChange={(event) => setInput(event.target.value)}
        />
        <Input
          label="Output per million"
          type="number"
          min={0}
          step="0.01"
          mono
          value={output}
          onChange={(event) => setOutput(event.target.value)}
        />
        <Input
          label="Cached input per million"
          type="number"
          min={0}
          step="0.01"
          mono
          value={cached}
          onChange={(event) => setCached(event.target.value)}
        />
        {error !== null && (
          <p className="field__error" role="alert">
            {error}
          </p>
        )}
      </form>
    </Dialog>
  );
}
