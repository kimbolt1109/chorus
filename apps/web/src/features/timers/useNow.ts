import { useEffect, useState } from "react";

/** The current time, re-read every `intervalMs` while `active`. The interval is cleared on unmount. */
export function useNow(intervalMs: number, active = true): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const interval = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(interval);
  }, [intervalMs, active]);
  return now;
}
