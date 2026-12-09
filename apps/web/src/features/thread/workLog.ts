import type { Run, ThreadItem, TurnItem } from "@chorus/core";

/** Steps that fold into a work log: tool calls, commands and file edits. */
export function isWorkItem(item: TurnItem): boolean {
  return item.type === "tool_call" || item.type === "command" || item.type === "file_change";
}

interface WorkCounts {
  reads: number;
  searches: number;
  fetches: number;
  tools: number;
  commands: number;
  edits: number;
}

function countWork(entries: readonly ThreadItem[]): WorkCounts {
  const counts: WorkCounts = { reads: 0, searches: 0, fetches: 0, tools: 0, commands: 0, edits: 0 };
  for (const { item } of entries) {
    if (item.type === "command") counts.commands += 1;
    else if (item.type === "file_change") counts.edits += item.changes.length;
    else if (item.type === "tool_call") {
      if (item.kind === "read") counts.reads += 1;
      else if (item.kind === "search" || item.kind === "web_search") counts.searches += 1;
      else if (item.kind === "fetch") counts.fetches += 1;
      else counts.tools += 1;
    }
  }
  return counts;
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** "42 seconds", "3 minutes", "2 hours": the length of time a run worked, in words. */
export function formatWorked(seconds: number): string {
  if (seconds < 60) return plural(seconds, "second", "seconds");
  if (seconds < 3_600) return plural(Math.round(seconds / 60), "minute", "minutes");
  return plural(Math.round(seconds / 3_600), "hour", "hours");
}

/** Whole seconds a finished run took, or null while it is still going or has no clock. */
export function runSeconds(run: Run): number | null {
  if (run.startedAt === null || run.endedAt === null) return null;
  const started = Date.parse(run.startedAt);
  const ended = Date.parse(run.endedAt);
  if (!Number.isFinite(started) || !Number.isFinite(ended) || ended <= started) return null;
  return Math.max(1, Math.round((ended - started) / 1_000));
}

/**
 * The one line a stretch of steps folds into: "Worked 42 seconds: read 4 files, ran 2 commands,
 * edited 2 files". The time is the run's, so it is only given when the stretch is all of the
 * run's work (`seconds` is null otherwise).
 */
export function workSummary(entries: readonly ThreadItem[], seconds: number | null): string {
  const counts = countWork(entries);
  const parts = [
    counts.reads > 0 && `read ${plural(counts.reads, "file", "files")}`,
    counts.searches > 0 &&
      `searched ${counts.searches === 1 ? "once" : `${counts.searches} times`}`,
    counts.fetches > 0 && `fetched ${plural(counts.fetches, "page", "pages")}`,
    counts.tools > 0 && `used ${plural(counts.tools, "tool", "tools")}`,
    counts.commands > 0 && `ran ${plural(counts.commands, "command", "commands")}`,
    counts.edits > 0 && `edited ${plural(counts.edits, "file", "files")}`,
  ].filter((part): part is string => part !== false);
  const list = parts.join(", ");
  if (seconds !== null) return `Worked ${formatWorked(seconds)}: ${list}`;
  return list.charAt(0).toUpperCase() + list.slice(1);
}
