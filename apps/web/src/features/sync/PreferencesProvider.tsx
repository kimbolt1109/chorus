import { DEFAULT_PREFERENCES, type Preferences } from "@chorus/core";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { applyThemePreference } from "@/features/theme/useTheme";

import { useConnectionState } from "./useConnectionState";
import { PreferencesContext } from "./usePreferences";
import { useRpc } from "./useRpc";

export function PreferencesProvider({ children }: { children: ReactNode }) {
  const { client, stores } = useRpc();
  const connection = useConnectionState();
  const [preferences, setPreferences] = useState<Preferences | null>(null);
  const [error, setError] = useState<string | null>(null);
  const revision = useRef(0);
  const latestRef = useRef<Preferences | null>(null);
  const committedRef = useRef<Preferences | null>(null);
  const streamedRef = useRef<Preferences | null>(null);
  const pendingCountRef = useRef(0);
  const inFlightRef = useRef<Promise<void> | null>(null);

  const applyDocument = useCallback((value: Preferences) => {
    applyThemePreference(value.theme);
    document.documentElement.dataset.colorblindDiff = String(value.colorblindDiff);
    document.documentElement.style.setProperty("--panel-motion-ms", `${value.panelMotionMs}ms`);
  }, []);

  const applyPreferences = useCallback(
    (updated: Preferences) => {
      latestRef.current = updated;
      setPreferences(updated);
      setError(null);
      applyDocument(updated);
    },
    [applyDocument],
  );

  const reload = useCallback(async () => {
    const requestRevision = ++revision.current;
    setError(null);
    try {
      const loaded = await client.call("preferences.get", {});
      if (requestRevision === revision.current && pendingCountRef.current === 0) {
        committedRef.current = loaded;
        applyPreferences(loaded);
      }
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

  useEffect(
    () =>
      stores.preferences.subscribe(() => {
        const { data } = stores.preferences.getSnapshot();
        if (data === null || data === streamedRef.current) return;
        streamedRef.current = data;
        committedRef.current = data;
        revision.current += 1;
        if (pendingCountRef.current === 0) applyPreferences(data);
      }),
    [stores, applyPreferences],
  );

  const updatePreferences = useCallback(
    (patch: Partial<Preferences>) => {
      const base = latestRef.current ?? DEFAULT_PREFERENCES;
      const optimistic: Preferences = { ...base, ...patch };
      revision.current += 1;
      pendingCountRef.current += 1;
      applyPreferences(optimistic);

      const execute = async (): Promise<Preferences> => {
        const streamedBefore = streamedRef.current;
        try {
          const updated = await client.call("preferences.update", { patch });
          // The stream sends a change before its answer, so what it sent meanwhile is as new or newer.
          const streamed = streamedRef.current;
          const committed = streamed === null || streamed === streamedBefore ? updated : streamed;
          committedRef.current = committed;
          revision.current += 1;
          pendingCountRef.current -= 1;
          if (pendingCountRef.current === 0) {
            applyPreferences(committed);
          }
          return updated;
        } catch (failure) {
          pendingCountRef.current -= 1;
          if (pendingCountRef.current === 0) {
            if (committedRef.current !== null) {
              applyPreferences(committedRef.current);
            } else {
              // Nothing was ever confirmed, so there is no state to roll back to: drop the
              // optimistic value and read the server's.
              latestRef.current = null;
              setPreferences(null);
              applyDocument(DEFAULT_PREFERENCES);
              void reload();
            }
          }
          throw failure;
        }
      };

      const previous = inFlightRef.current;
      const run = previous === null ? execute() : previous.then(execute, execute);
      const marker = run.then(
        () => {
          if (inFlightRef.current === marker) inFlightRef.current = null;
        },
        () => {
          if (inFlightRef.current === marker) inFlightRef.current = null;
        },
      );
      inFlightRef.current = marker;
      return run;
    },
    [client, applyPreferences, applyDocument, reload],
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
