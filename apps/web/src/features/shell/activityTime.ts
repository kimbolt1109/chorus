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
  const minutes = Math.ceil((Date.parse(resetAt) - now) / 60_000);
  if (!Number.isFinite(minutes)) return undefined;
  if (minutes <= 0) return "reset due";
  if (minutes < 60) return "resets in " + minutes + "m";
  if (minutes < 24 * 60) {
    const hours = Math.floor(minutes / 60) + "h";
    const remaining = minutes % 60;
    return "resets in " + hours + (remaining > 0 ? " " + remaining + "m" : "");
  }
  const date = new Intl.DateTimeFormat(undefined, {
    weekday: "short",
    hour: "numeric",
    minute: "2-digit",
  });
  return "resets " + date.format(new Date(resetAt));
}
