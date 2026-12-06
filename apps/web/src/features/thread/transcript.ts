import type { Run, ThreadItem, TurnItem } from "@chorus/core";

/** One run with the turn items it produced, in arrival order. */
export interface RunGroup {
  run: Run;
  items: ThreadItem[];
}

/**
 * Groups items under their run. Runs come out in ordinal order (oldest first), which is the
 * order the transcript reads in; a run with no items still gets a group.
 */
export function groupByRun(snapshot: {
  runs: readonly Run[];
  items: readonly ThreadItem[];
}): RunGroup[] {
  const byRun = new Map<string, ThreadItem[]>();
  for (const entry of snapshot.items) {
    const list = byRun.get(entry.runId);
    if (list === undefined) byRun.set(entry.runId, [entry]);
    else list.push(entry);
  }
  const ordered = [...snapshot.runs].sort((a, b) => a.ordinal - b.ordinal);
  return ordered.map((run) => ({ run, items: byRun.get(run.id) ?? [] }));
}
/** Turn items that render directly in the transcript rather than nested under another item. */
export function topLevel(items: readonly ThreadItem[]): ThreadItem[] {
  return items.filter((entry) => entry.item.parentItemId === undefined);
}

/** Children of `item`, for tool calls and subagents that belong to a parent item. */
export function childrenOf(items: readonly ThreadItem[], item: TurnItem): ThreadItem[] {
  return items.filter((entry) => entry.item.parentItemId === item.id);
}

/** Number of completed tool rows in `items`; used for the "N tools" summary line. */
export function countQuietTools(items: readonly ThreadItem[]): number {
  return items.filter((entry) => isQuietTool(entry.item)).length;
}

export function isQuietTool(item: TurnItem): boolean {
  return item.type === "tool_call" && item.status === "completed";
}

/** How many +/- lines a unified diff contains, for the edit card's stat. */
export function diffStat(diff: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+") && !line.startsWith("+++")) added += 1;
    else if (line.startsWith("-") && !line.startsWith("---")) removed += 1;
  }
  return { added, removed };
}
