import { useEffect, useState } from "react";

import { DEFAULT_LOOKBACK_MS } from "./todayModel";

const STORAGE_KEY = "chorus.today.lastSeen";

function readLastSeen(): number {
  try {
    const stored = Number(localStorage.getItem(STORAGE_KEY));
    if (Number.isFinite(stored) && stored > 0) return stored;
  } catch {
    // Storage can be unavailable; the default lookback still answers.
  }
  return Date.now() - DEFAULT_LOOKBACK_MS;
}

function writeLastSeen(): void {
  try {
    localStorage.setItem(STORAGE_KEY, String(Date.now()));
  } catch {
    // Ignore storage errors.
  }
}

/**
 * When the owner last left Today, read once on arrival. Leaving the page (or closing the tab)
 * records the new time, so "Finished since you were last here" never repeats itself.
 */
export function useLastSeen(): number {
  const [lastSeen] = useState(readLastSeen);
  useEffect(() => {
    window.addEventListener("pagehide", writeLastSeen);
    return () => {
      window.removeEventListener("pagehide", writeLastSeen);
      writeLastSeen();
    };
  }, []);
  return lastSeen;
}
