import { useCallback, useState } from "react";

import { usePreferences } from "@/features/sync/usePreferences";
import { useToast } from "@/ui/overlays/useToast";

export interface GrokBotSetting {
  enabled: boolean;
  /** False until preferences load, and while a change is being saved. */
  canChange: boolean;
  /** Saves the switch; resolves true when the server accepted it. */
  set(next: boolean): Promise<boolean>;
}

/** The GrokBot on/off switch: `preferences.grokBotEnabled`, saved through `preferences.update`. */
export function useGrokBot(): GrokBotSetting {
  const { preferences, ready, updatePreferences } = usePreferences();
  const toast = useToast();
  const [saving, setSaving] = useState(false);

  const set = useCallback(
    async (next: boolean) => {
      setSaving(true);
      try {
        await updatePreferences({ grokBotEnabled: next });
        return true;
      } catch (failure) {
        toast({
          kind: "danger",
          title: next ? "Could not turn GrokBot on" : "Could not turn GrokBot off",
          message: failure instanceof Error ? failure.message : "Try again.",
        });
        return false;
      } finally {
        setSaving(false);
      }
    },
    [updatePreferences, toast],
  );

  return { enabled: preferences.grokBotEnabled, canChange: ready && !saving, set };
}
