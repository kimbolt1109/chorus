import type { TurnItem } from "@chorus/core";

/** What a thread shows where the CLI replaced the older part of its conversation by a summary. */
export function compactionNotice(id: string, parentItemId?: string): TurnItem {
  return {
    id,
    type: "notice",
    status: "completed",
    level: "info",
    text: "The conversation was shortened by the CLI.",
    ...(parentItemId === undefined ? {} : { parentItemId }),
  };
}
