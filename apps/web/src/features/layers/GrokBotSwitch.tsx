import type { ReactNode } from "react";

import { Switch } from "@/ui/controls/Switch";

import { useGrokBot } from "./useGrokBot";

/** The GrokBot switch, the same control on the Layers page and in Settings. */
export function GrokBotSwitch({
  id,
  label = "GrokBot layers",
  description,
  onChanged,
}: {
  id?: string;
  label?: string;
  description?: ReactNode;
  /** Called after the server accepted the new value. */
  onChanged?(enabled: boolean): void;
}) {
  const grokBot = useGrokBot();
  return (
    <Switch
      id={id}
      label={label}
      description={description}
      checked={grokBot.enabled}
      disabled={!grokBot.canChange}
      onChange={(next) => {
        void grokBot.set(next).then((saved) => {
          if (saved) onChanged?.(next);
        });
      }}
    />
  );
}
