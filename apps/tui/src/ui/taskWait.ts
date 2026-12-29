import type { TeamTask } from "@chorus/core";

function localTime(iso: string, now: number): string {
  const at = new Date(iso);
  const time = at.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  if (at.toDateString() === new Date(now).toDateString()) return `at ${time}`;
  return `${at.toLocaleDateString("en-GB", { day: "numeric", month: "short" })}, ${time}`;
}

/** What a task waits for that nobody has to do anything about, or null. */
export function taskWait(
  { outage, parked }: Pick<TeamTask, "outage" | "parked">,
  labelOf: (profileId: string) => string = (profileId) => profileId,
  now: number = Date.now(),
): string | null {
  if (outage !== undefined) {
    return `${labelOf(outage.profileId)} does not answer, next try ${localTime(outage.nextTryAt, now)}`;
  }
  if (parked === undefined) return null;
  return `Waits for ${labelOf(parked.profileId)}, opens ${localTime(parked.opensAt, now)}`;
}
