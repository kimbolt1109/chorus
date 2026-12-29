import { newestText, type ThreadSnapshot, type TurnItem } from "@chorus/core";

import { transcriptItems } from "@/views/ownMessage.js";

/** One matching line of a thread, with the item it came from. */
export interface FindHit {
  readonly label: string;
  readonly text: string;
  readonly itemId: string;
}

function textOf(item: { type: string } & Record<string, unknown>): string[] {
  switch (item.type) {
    case "user_message":
    case "assistant_message":
    case "reasoning":
      return [String(item.text ?? "")];
    case "command":
      return [String(item.command ?? ""), String(item.outputPreview ?? "")];
    case "tool_call":
      return [
        String(item.title ?? ""),
        String(item.inputPreview ?? ""),
        String(item.resultPreview ?? ""),
      ];
    case "file_change": {
      const changes = (item.changes as { path: string; diff?: string }[] | undefined) ?? [];
      return changes.flatMap((change) => [change.path, change.diff ?? ""]);
    }
    case "notice":
      return [String(item.text ?? "")];
    case "error":
      return [String((item.failure as { message?: string } | undefined)?.message ?? "")];
    case "proposed_plan":
      return [String(item.markdown ?? "")];
    default:
      return [];
  }
}

/** A reply that is still being written, with the text that has only been streamed so far. */
function asWritten(item: TurnItem, liveOutput: Readonly<Record<string, string>>): TurnItem {
  if (item.type !== "assistant_message" || !item.streaming) return item;
  return { ...item, text: newestText(item.text, liveOutput[item.id]) };
}

/** Lines in the thread's transcript that contain the query, newest first. */
export function findInTranscript(
  snapshot: ThreadSnapshot | null,
  query: string,
  liveOutput: Readonly<Record<string, string>> = {},
  limit = 40,
): FindHit[] {
  const term = query.trim().toLowerCase();
  if (snapshot === null || term === "") return [];
  const hits: FindHit[] = [];
  for (const entry of transcriptItems(snapshot).reverse()) {
    for (const block of textOf(asWritten(entry.item, liveOutput) as never)) {
      for (const line of block.split("\n")) {
        if (line.toLowerCase().includes(term)) {
          hits.push({
            label: entry.item.type,
            text: line.trim().slice(0, 160),
            itemId: entry.item.id,
          });
          if (hits.length >= limit) return hits;
        }
      }
    }
  }
  return hits;
}
