import type { ReclaimResult } from "@chorus/core";

import { formatBytes } from "@/features/thread/composerMenus";

/** What a dry run would free, or what a reclaim has freed. */
export function reclaimText(result: ReclaimResult): string {
  const uploads = result.unusedAttachments ?? 0;
  const uploadBytes = formatBytes(result.unusedAttachmentBytes ?? 0);
  if (result.dryRun) {
    const database = `${result.prunedEvents.toLocaleString()} events and ${result.prunedUsageRecords.toLocaleString()} usage rows can be pruned, about ${formatBytes(result.reclaimedBytes)}.`;
    if (uploads === 0) return database;
    return `${database} ${counted(uploads, "unused upload")} can be deleted, ${uploadBytes}.`;
  }
  const database = `${formatBytes(result.reclaimedBytes)} freed; the database is now ${formatBytes(result.afterBytes)}.`;
  if (uploads === 0) return database;
  return `${database} ${counted(uploads, "unused upload")} deleted, ${uploadBytes}.`;
}

function counted(count: number, noun: string): string {
  return `${count.toLocaleString()} ${noun}${count === 1 ? "" : "s"}`;
}
