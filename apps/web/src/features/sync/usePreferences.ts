import { DEFAULT_PREFERENCES, type Preferences } from "@chorus/core";
import { createContext, useContext } from "react";

export interface PreferencesContextValue {
  preferences: Preferences;
  ready: boolean;
  error: string | null;
  reload(): Promise<void>;
  updatePreferences(patch: Partial<Preferences>): Promise<Preferences>;
}

export const PreferencesContext = createContext<PreferencesContextValue>({
  preferences: DEFAULT_PREFERENCES,
  ready: false,
  error: null,
  reload: async () => undefined,
  updatePreferences: async () => Promise.reject(new Error("Preferences are unavailable")),
});

export function usePreferences(): PreferencesContextValue {
  return useContext(PreferencesContext);
}
