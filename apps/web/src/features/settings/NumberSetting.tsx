import { useEffect, useState } from "react";

import { Input } from "@/ui/controls/Input";

import { validateIntInRange } from "./settingsModel";

/** An integer field that validates and saves on blur or Enter, never mid-typing. */
export function NumberSetting({
  label,
  value,
  min,
  max,
  busy = false,
  onCommit,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  busy?: boolean;
  onCommit(value: number): Promise<boolean>;
}) {
  const [draft, setDraft] = useState(String(value));
  const [error, setError] = useState<string | null>(null);

  useEffect(() => setDraft(String(value)), [value]);

  async function commit() {
    const parsed = validateIntInRange(draft, min, max, label);
    if (!parsed.ok) {
      setError(parsed.error);
      return;
    }
    setError(null);
    setDraft(String(parsed.value));
    if (parsed.value !== value) {
      const saved = await onCommit(parsed.value);
      if (!saved) setDraft(String(value));
    }
  }

  return (
    <Input
      label={label}
      type="number"
      inputMode="numeric"
      mono
      min={min}
      max={max}
      disabled={busy}
      value={draft}
      error={error ?? undefined}
      onChange={(event) => {
        setDraft(event.target.value);
        setError(null);
      }}
      onKeyDown={(event) => {
        if (event.key !== "Enter") return;
        event.preventDefault();
        void commit();
      }}
      onBlur={() => {
        void commit();
      }}
    />
  );
}
