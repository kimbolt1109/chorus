const UNITS: ReadonlyArray<readonly [size: number, suffix: string]> = [
  [1_000_000_000, "b"],
  [1_000_000, "m"],
  [1_000, "k"],
];

/** A count in a few characters: 25_400_000_000 is "25.4b", 183_700_000 is "183.7m", 950 is "950". */
export function formatCompactCount(count: number): string {
  const whole = Math.max(0, Math.round(count));
  for (const [index, [size, suffix]] of UNITS.entries()) {
    if (whole < size) continue;
    const tenths = Math.round((whole / size) * 10) / 10;
    // 999,960,000 rounds to 1,000.0m, which reads better as 1b.
    const larger = UNITS[index - 1];
    if (tenths >= 1000 && larger !== undefined) return `1${larger[1]}`;
    return `${Number.isInteger(tenths) ? String(tenths) : tenths.toFixed(1)}${suffix}`;
  }
  return String(whole);
}
