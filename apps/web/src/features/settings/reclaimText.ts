import type { ReclaimResult } from "@chorus/core";

import { formatBytes } from "@/features/thread/composerMenus";

export const RECLAIM_EVENTS_AFTER_DAYS = 30;

/** What a dry run would free, or what a reclaim has freed. */
export function reclaimText(result: ReclaimResult): string {
  const uploads = result.unusedAttachments ?? 0;
  const checkpoints = result.oldCheckpoints ?? 0;
  const uploadBytes = formatBytes(result.unusedAttachmentBytes ?? 0);
  if (result.dryRun) {
    const parts = [
      `${result.prunedEvents.toLocaleString()} events and ${result.prunedUsageRecords.toLocaleString()} usage rows can be pruned, about ${formatBytes(result.reclaimedBytes)}.`,
    ];
    if (uploads > 0) {
      parts.push(`${counted(uploads, "unused upload")} can be deleted, ${uploadBytes}.`);
    }
    if (checkpoints > 0) {
      parts.push(
        `${counted(checkpoints, "checkpoint")} of chat turns older than 30 days can be deleted; those turns can then no longer be reverted or show their changes.`,
      );
    }
    return parts.join(" ");
  }
  const parts = [
    `${formatBytes(result.reclaimedBytes)} freed; the database is now ${formatBytes(result.afterBytes)}.`,
  ];
  if (uploads > 0) parts.push(`${counted(uploads, "unused upload")} deleted, ${uploadBytes}.`);
  if (checkpoints > 0) parts.push(`${counted(checkpoints, "old checkpoint")} deleted.`);
  return parts.join(" ");
}

function counted(count: number, noun: string): string {
  return `${count.toLocaleString()} ${noun}${count === 1 ? "" : "s"}`;
}
