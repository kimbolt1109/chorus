import { useSyncExternalStore } from "react";

export type ThemePreference = "system" | "light" | "dark";
export type ResolvedTheme = "dark" | "light";

const STORAGE_KEY = "chorus.theme";
const listeners = new Set<() => void>();

function readStoredPreference(): ThemePreference {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw === "light" || raw === "dark" || raw === "system") return raw;
  } catch {
    // Ignore storage errors in restricted contexts.
  }
  const attr = document.documentElement.dataset.theme;
  if (attr === "light" || attr === "dark") return attr;
  return "system";
}

function systemIsLight(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-color-scheme: light)").matches
  );
}

let currentPreference: ThemePreference = readStoredPreference();

export function resolveTheme(preference: ThemePreference): ResolvedTheme {
  if (preference === "light" || preference === "dark") return preference;
  return systemIsLight() ? "light" : "dark";
}

export function applyThemePreference(preference: ThemePreference): void {
  currentPreference = preference;
  if (preference === "system") {
    delete document.documentElement.dataset.theme;
  } else {
    document.documentElement.dataset.theme = preference;
  }
  try {
    localStorage.setItem(STORAGE_KEY, preference);
  } catch {
    // Ignore storage errors when disabled.
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  const media =
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-color-scheme: light)")
      : null;
  const onMediaChange = () => {
    if (currentPreference === "system") listener();
  };
  media?.addEventListener("change", onMediaChange);
  return () => {
    listeners.delete(listener);
    media?.removeEventListener("change", onMediaChange);
  };
}

function getSnapshot(): ThemePreference {
  const attr = document.documentElement.dataset.theme;
  if (attr === "light" && currentPreference !== "light") return "light";
  if (attr === "dark" && currentPreference !== "dark") return "dark";
  return currentPreference;
}

export function useTheme() {
  const preference = useSyncExternalStore(
    subscribe,
    getSnapshot,
    () => "system" as ThemePreference,
  );
  const theme = resolveTheme(preference);

  function setThemePreference(next: ThemePreference) {
    applyThemePreference(next);
  }

  function toggleTheme() {
    applyThemePreference(theme === "light" ? "dark" : "light");
  }

  return { theme, preference, setThemePreference, toggleTheme };
}
