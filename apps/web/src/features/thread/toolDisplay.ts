import type { ThreadItem, ToolDisplayMode, TurnItem } from "@chorus/core";

const TOOL_TYPES = new Set<TurnItem["type"]>(["tool_call", "command", "file_change"]);

/** Tool rows, file edits, and shell commands: the rows the display modes hide. */
export function isToolItem(item: TurnItem): boolean {
  return TOOL_TYPES.has(item.type);
}

/**
 * The items a run shows for the selected tool display mode. Zen keeps only the
 * final assistant message plus requests, errors, notices and what the person
 * wrote during the turn, so a failing turn still explains itself.
 */
export function visibleAgentItems(
  items: readonly ThreadItem[],
  mode: ToolDisplayMode,
): ThreadItem[] {
  if (mode === "all") return [...items];
  if (mode === "hide_successful") {
    return items.filter((entry) => !(isToolItem(entry.item) && entry.item.status === "completed"));
  }
  if (mode === "hide_all") {
    return items.filter((entry) => !isToolItem(entry.item));
  }
  const reversed = [...items].reverse();
  const lastAssistant =
    reversed.find(
      (entry) => entry.item.type === "assistant_message" && entry.item.text.trim() !== "",
    ) ?? reversed.find((entry) => entry.item.type === "assistant_message");
  return items.filter((entry) => {
    if (entry === lastAssistant) return true;
    return (
      entry.item.type === "user_message" ||
      entry.item.type === "request" ||
      entry.item.type === "error" ||
      entry.item.type === "notice" ||
      entry.item.type === "proposed_plan"
    );
  });
}
