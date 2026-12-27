import type { ProviderEntry, TeamTask } from "@chorus/core";

import { dayOffset, dayWord, formatClock } from "@/features/timers/timeWords";

/** "14:05", "Tomorrow 03:00", "Mon 03:00". */
function clock(iso: string, now: number): string {
  const at = Date.parse(iso);
  return dayOffset(at, now) === 0 ? formatClock(at) : `${dayWord(at, now)} ${formatClock(at)}`;
}

/** What a task waits for that nobody has to do anything about, or null. */
export function taskWait(
  task: TeamTask,
  providers: readonly ProviderEntry[],
  now: number,
): string | null {
  const labelOf = (profileId: string): string =>
    providers.find(({ profile }) => profile.id === profileId)?.profile.label ?? profileId;
  if (task.outage !== undefined) {
    const { profileId, nextTryAt } = task.outage;
    return `${labelOf(profileId)} does not answer. Next try at ${clock(nextTryAt, now)}.`;
  }
  return null;
}
