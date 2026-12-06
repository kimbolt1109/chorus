export function relativeAge(then: string, now: number): string | undefined {
  const age = Math.max(0, Math.floor((now - Date.parse(then)) / 1_000));
  if (!Number.isFinite(age)) return undefined;
  if (age < 60) return age + "s";
  if (age < 3_600) return Math.floor(age / 60) + "m";
  if (age < 86_400) return Math.floor(age / 3_600) + "h";
  return Math.floor(age / 86_400) + "d";
}

export function quotaReset(resetAt: string | null, now: number): string | undefined {
  if (resetAt === null) return undefined;
  const reset = Date.parse(resetAt);
  const minutes = Math.ceil((reset - now) / 60_000);
  if (!Number.isFinite(minutes)) return undefined;
  if (minutes <= 0) return "reset due";
  if (minutes < 60) return "resets in " + minutes + "m";
  if (minutes < 24 * 60) {
    const hours = Math.floor(minutes / 60) + "h";
    const remaining = minutes % 60;
    return "resets in " + hours + (remaining > 0 ? " " + remaining + "m" : "");
  }
  const { hourCycle, timeZone } = new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
  }).resolvedOptions();
  const clock = new Intl.DateTimeFormat("en", {
    hourCycle,
    timeZone,
    weekday: "short",
    hour: hourCycle === "h11" || hourCycle === "h12" ? "numeric" : "2-digit",
    minute: "2-digit",
  });
  const parts = new Map(clock.formatToParts(reset).map(({ type, value }) => [type, value]));
  const period = parts.get("dayPeriod");
  return (
    "resets " +
    parts.get("weekday") +
    " " +
    parts.get("hour") +
    ":" +
    parts.get("minute") +
    (period ? " " + period : "")
  );
}
