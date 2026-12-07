import { DEFAULT_PREFERENCES, type Preferences } from "@chorus/core";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { applyThemePreference } from "@/features/theme/useTheme";

import { useConnectionState } from "./useConnectionState";
import { PreferencesContext } from "./usePreferences";
import { useRpc } from "./useRpc";

export function PreferencesProvider({ children }: { children: ReactNode }) {
  const { client } = useRpc();
  const connection = useConnectionState();
  const [preferences, setPreferences] = useState<Preferences | null>(null);
  const [error, setError] = useState<string | null>(null);
  const revision = useRef(0);

  const applyPreferences = useCallback((updated: Preferences) => {
    setPreferences(updated);
    setError(null);
    applyThemePreference(updated.theme);
    document.documentElement.dataset.colorblindDiff = String(updated.colorblindDiff);
    document.documentElement.style.setProperty("--panel-motion-ms", `${updated.panelMotionMs}ms`);
  }, []);

  const reload = useCallback(async () => {
    const requestRevision = ++revision.current;
    setError(null);
    try {
      const loaded = await client.call("preferences.get", {});
      if (requestRevision === revision.current) applyPreferences(loaded);
    } catch (failure) {
      if (requestRevision === revision.current) {
        setError(failure instanceof Error ? failure.message : "Could not load preferences.");
      }
    }
  }, [client, applyPreferences]);

  useEffect(() => {
    if (connection !== "open") return;
    void reload();
    return () => {
      revision.current += 1;
    };
  }, [connection, reload]);

  const updatePreferences = useCallback(
    async (patch: Partial<Preferences>) => {
      const updated = await client.call("preferences.update", { patch });
      revision.current += 1;
      applyPreferences(updated);
      return updated;
    },
    [client, applyPreferences],
  );

  const value = useMemo(
    () => ({
      preferences: preferences ?? DEFAULT_PREFERENCES,
      ready: preferences !== null,
      error,
      reload,
      updatePreferences,
    }),
    [preferences, error, reload, updatePreferences],
  );

  return <PreferencesContext value={value}>{children}</PreferencesContext>;
}
