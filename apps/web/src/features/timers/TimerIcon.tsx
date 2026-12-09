/** The glyphs the timers screens draw, from the v2 prototype (stroke 1.9, round caps and joins). */
const SHAPES = {
  check: <path d="m5 12.5 4.5 4.5L19 7.5" />,
  close: <path d="M6 6l12 12M18 6 6 18" />,
  alert: (
    <>
      <path d="M12 4 2.8 19.5h18.4z" />
      <path d="M12 10v4.5M12 17.5h0" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </>
  ),
  down: <path d="m6 9 6 6 6-6" />,
  team: (
    <>
      <circle cx="9" cy="8" r="3" />
      <path d="M3 20c0-3 3-5 6-5s6 2 6 5" />
      <path d="M16 5a3 3 0 0 1 0 6M21 20c0-2-1-4-3-4.6" />
    </>
  ),
  terminal: <path d="m5 8 4 4-4 4M12 16h7" />,
  window: (
    <>
      <rect x="3" y="5" width="18" height="14" rx="3" />
      <path d="M3 10h18" />
    </>
  ),
} as const;

export type TimerIconName = keyof typeof SHAPES;

export function TimerIcon({ name, small }: { name: TimerIconName; small?: boolean }) {
  return (
    <svg
      className={small ? "tm-icon tm-icon--sm" : "tm-icon"}
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
    >
      {SHAPES[name]}
    </svg>
  );
}
