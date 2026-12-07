import { useEffect, useState } from "react";

import { Input } from "@/ui/controls/Input";

import { validateIntInRange } from "./settingsModel";

/** An integer field that validates and saves on blur, never mid-typing. */
export function NumberSetting({
  label,
  value,
  min,
  max,
  busy,
  onCommit,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  busy: boolean;
  onCommit(value: number): Promise<boolean>;
}) {
  const [draft, setDraft] = useState(String(value));
  const [error, setError] = useState<string | null>(null);

  useEffect(() => setDraft(String(value)), [value]);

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
      onBlur={() => {
        const parsed = validateIntInRange(draft, min, max, label);
        if (!parsed.ok) {
          setError(parsed.error);
          return;
        }
        setError(null);
        setDraft(String(parsed.value));
        if (parsed.value !== value) void onCommit(parsed.value);
      }}
    />
  );
}
