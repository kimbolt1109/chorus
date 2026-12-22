import type { ThreadItem, TurnItem } from "@chorus/core";

import type { Theme } from "@/ui/theme.js";

/** The steps between two messages, which fold into one line. */
export interface WorkGroup {
  readonly kind: "group";
  readonly id: string;
  readonly entries: readonly ThreadItem[];
}

export interface SingleItem {
  readonly kind: "item";
  readonly entry: ThreadItem;
}

export function isLive(item: TurnItem): boolean {
  return item.status === "running" || item.status === "pending";
}

function isWork(item: TurnItem): boolean {
  return (
    item.type === "command" ||
    item.type === "file_change" ||
    item.type === "tool_call" ||
    item.type === "reasoning"
  );
}

function isBlankMessage(item: TurnItem): boolean {
  return item.type === "assistant_message" && !isLive(item) && item.text.trim() === "";
}

/** Items with nothing left to say, which must not split the work around them in two. */
function isQuiet(item: TurnItem): boolean {
  return isBlankMessage(item) || (item.type === "request" && item.status === "completed");
}

/**
 * Joins neighbouring steps into groups. Messages, to-dos, plans, errors and open requests stand
 * alone, so folding never hides something the owner has to read.
 */
export function groupWork(entries: readonly ThreadItem[]): (WorkGroup | SingleItem)[] {
  const blocks: (WorkGroup | SingleItem)[] = [];
  let run: ThreadItem[] = [];
  let quiet: ThreadItem[] = [];
  const closeRun = (): void => {
    const first = run[0];
    if (first !== undefined) {
      blocks.push({ kind: "group", id: `work:${first.item.id}`, entries: run });
    }
    blocks.push(...quiet.map((entry) => ({ kind: "item" as const, entry })));
    run = [];
    quiet = [];
  };
  for (const entry of entries) {
    if (isWork(entry.item)) {
      run.push(...quiet.filter(({ item }) => run.length > 0 && !isBlankMessage(item)), entry);
      quiet = [];
    } else if (isQuiet(entry.item) && run.length > 0) {
      quiet.push(entry);
    } else {
      closeRun();
      blocks.push({ kind: "item", entry });
    }
  }
  closeRun();
  return blocks;
}

function plural(count: number, one: string, many: string = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** What the finished steps were: `1 command, 5 edits, 3 reads, 1 tool`. Empty when none finished. */
export function describeWork(items: readonly TurnItem[]): string {
  const counts = { command: 0, edit: 0, read: 0, search: 0, fetch: 0, tool: 0, thought: 0 };
  for (const item of items) {
    if (isLive(item)) continue;
    if (item.type === "command") counts.command += 1;
    else if (item.type === "file_change") counts.edit += Math.max(1, item.changes.length);
    else if (item.type === "reasoning") counts.thought += 1;
    else if (item.type === "tool_call") {
      if (item.kind === "read" || item.kind === "fetch") counts[item.kind] += 1;
      else if (item.kind === "search" || item.kind === "web_search") counts.search += 1;
      else counts.tool += 1;
    }
  }
  return [
    counts.command > 0 ? plural(counts.command, "command") : "",
    counts.edit > 0 ? plural(counts.edit, "edit") : "",
    counts.read > 0 ? plural(counts.read, "read") : "",
    counts.search > 0 ? plural(counts.search, "search", "searches") : "",
    counts.fetch > 0 ? plural(counts.fetch, "fetch", "fetches") : "",
    counts.tool > 0 ? plural(counts.tool, "tool") : "",
    counts.thought > 0 ? plural(counts.thought, "thought") : "",
  ]
    .filter((part) => part !== "")
    .join(", ");
}

function hasFailed(item: TurnItem): boolean {
  if (isLive(item)) return false;
  return item.status === "failed" || (item.type === "command" && (item.exitCode ?? 0) !== 0);
}

/** The line a group folds into: `+` closed, `-` open. Null while none of its steps has finished. */
export function groupHeading(group: WorkGroup, isOpen: boolean, theme: Theme): string | null {
  const { styler, palette } = theme;
  const items = group.entries.map((entry) => entry.item);
  const summary = describeWork(items);
  if (summary === "") return null;
  const failed = items.filter(hasFailed).length;
  const text = `${isOpen ? "−" : "+"} ${summary}`;
  return (
    styler.fgHex(isOpen ? palette.text : palette.muted, text) +
    (failed === 0 ? "" : styler.fgHex(palette.danger, `, ${failed} failed`))
  );
}
