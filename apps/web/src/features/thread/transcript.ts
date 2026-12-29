import type { RequestState, Run, ThreadItem, TurnItem } from "@chorus/core";

/** One run with the turn items it produced, in arrival order, and what it asked for. */
export interface RunGroup {
  run: Run;
  items: readonly ThreadItem[];
  requests: readonly RequestState[];
}

function listByRun<T extends { runId: string }>(entries: readonly T[]): Map<string, T[]> {
  const byRun = new Map<string, T[]>();
  for (const entry of entries) {
    const list = byRun.get(entry.runId);
    if (list === undefined) byRun.set(entry.runId, [entry]);
    else list.push(entry);
  }
  return byRun;
}

/**
 * Groups items and requests under their run. Runs come out in ordinal order (oldest first), which
 * is the order the transcript reads in; a run with no items still gets a group.
 */
export function groupByRun(snapshot: {
  runs: readonly Run[];
  items: readonly ThreadItem[];
  requests: readonly RequestState[];
}): RunGroup[] {
  const items = listByRun(snapshot.items);
  const requests = listByRun(snapshot.requests);
  const ordered = [...snapshot.runs].sort((a, b) => a.ordinal - b.ordinal);
  return ordered.map((run) => ({
    run,
    items: items.get(run.id) ?? [],
    requests: requests.get(run.id) ?? [],
  }));
}

function sameEntries<T>(a: readonly T[], b: readonly T[]): boolean {
  return a.length === b.length && a.every((entry, index) => entry === b[index]);
}

/** `next`, with every group and list taken from `previous` where it holds the same entries. */
export function reuseGroups(
  previous: readonly RunGroup[],
  next: readonly RunGroup[],
): readonly RunGroup[] {
  const before = new Map(previous.map((group) => [group.run.id, group]));
  return next.map((group) => {
    const old = before.get(group.run.id);
    if (old === undefined) return group;
    const items = sameEntries(old.items, group.items) ? old.items : group.items;
    const requests = sameEntries(old.requests, group.requests) ? old.requests : group.requests;
    const unchanged = old.run === group.run && items === old.items && requests === old.requests;
    return unchanged ? old : { run: group.run, items, requests };
  });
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
