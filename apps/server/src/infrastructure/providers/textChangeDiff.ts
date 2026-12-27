import { changedLines } from "./lineDiff.js";
import { renderDiff, type BoundedDiff, type DiffHunk } from "./unifiedDiff.js";

const CONTEXT_LINES = 3;
const NO_NEWLINE = "\n\\ No newline at end of file";

interface TextLines {
  /** Without line endings; a last line with no newline carries the marker diffs use for it. */
  lines: string[];
  /** For each line that has an ending, whether it is CRLF. */
  isCrlf: boolean[];
}

/** Lines `oldFrom..oldTo` of the old text become lines `newFrom..newTo` of the new one. */
interface Region {
  oldFrom: number;
  oldTo: number;
  newFrom: number;
  newTo: number;
}

/**
 * The unified diff between two versions of a text; `oldText` is null for a new file. Lines are
 * compared without their CR, so a file that only switches line endings does not read as rewritten:
 * that change, and one of just the final newline, is said in words on the first `@@` line, after
 * the caller's own remark.
 */
export function textChangeDiff(
  path: string,
  oldText: string | null,
  newText: string,
  remark: string = "",
): BoundedDiff {
  const header = diffHeader(path, oldText === null);
  const saying = (note: string): string => [remark, note].filter(Boolean).join(". ");
  const before = splitText(oldText ?? "");
  const after = splitText(newText);
  const { regions, hasMovedEnding } = compareLines(before, after);
  const endings = endingsChange(before, after, hasMovedEnding);
  if (regions.length > 0) {
    const note =
      finalNewlineChange(oldText ?? "", newText) ??
      (endings === undefined ? "" : `Line endings change ${endings}`.trimEnd());
    return renderDiff(header, hunksOf(before.lines, after.lines, regions), saying(note));
  }
  const note =
    endings !== undefined
      ? `Only line endings change${endings === "" ? "" : `, ${endings}`}`
      : newText === ""
        ? "The file is empty"
        : "The text does not change";
  const [oldLines, newLines] = [before.lines.length, after.lines.length];
  const whole = {
    oldStart: Math.min(oldLines, 1),
    oldLines,
    newStart: Math.min(newLines, 1),
    newLines,
    lines: [],
  };
  return renderDiff(header, [whole], saying(note));
}

export function diffHeader(path: string, isNew: boolean): string {
  const shown = path.replace(/\\/g, "/");
  return `--- ${isNew ? "/dev/null" : `a/${shown}`}\n+++ b/${shown}\n`;
}

function splitText(text: string): TextLines {
  const pieces = text.split("\n");
  const unfinished = pieces.pop() ?? "";
  const isCrlf = pieces.map((line) => line.endsWith("\r"));
  const lines = pieces.map((line, index) => (isCrlf[index] === true ? line.slice(0, -1) : line));
  if (unfinished !== "") lines.push(unfinished + NO_NEWLINE);
  return { lines, isCrlf };
}

function compareLines(
  before: TextLines,
  after: TextLines,
): { regions: Region[]; hasMovedEnding: boolean } {
  const { removed, added } = changedLines(before.lines, after.lines);
  const regions: Region[] = [];
  let hasMovedEnding = false;
  let old = 0;
  let next = 0;
  while (old < removed.length || next < added.length) {
    const [oldFrom, newFrom] = [old, next];
    while (removed[old] === 1) old += 1;
    while (added[next] === 1) next += 1;
    if (old > oldFrom || next > newFrom) {
      regions.push({ oldFrom, oldTo: old, newFrom, newTo: next });
      continue;
    }
    if (before.isCrlf[old] !== after.isCrlf[next]) hasMovedEnding = true;
    old += 1;
    next += 1;
  }
  return { regions, hasMovedEnding };
}

function hunksOf(
  before: readonly string[],
  after: readonly string[],
  regions: readonly Region[],
): DiffHunk[] {
  const groups: Region[][] = [];
  for (const region of regions) {
    const previous = groups.at(-1)?.at(-1);
    if (previous !== undefined && region.oldFrom - previous.oldTo <= 2 * CONTEXT_LINES) {
      groups.at(-1)?.push(region);
    } else {
      groups.push([region]);
    }
  }
  return groups.map((group) => hunkOf(before, after, group));
}

function hunkOf(
  before: readonly string[],
  after: readonly string[],
  group: readonly Region[],
): DiffHunk {
  const first = group[0] ?? { oldFrom: 0, newFrom: 0 };
  const start = Math.max(0, first.oldFrom - CONTEXT_LINES);
  const newStart = first.newFrom - (first.oldFrom - start);
  const lines: string[] = [];
  let at = start;
  let newLines = 0;
  const copy = (to: number): void => {
    for (; at < to; at += 1) {
      lines.push(` ${before[at] ?? ""}`);
      newLines += 1;
    }
  };
  for (const { oldFrom, oldTo, newFrom, newTo } of group) {
    copy(oldFrom);
    for (; at < oldTo; at += 1) lines.push(`-${before[at] ?? ""}`);
    for (let line = newFrom; line < newTo; line += 1) lines.push(`+${after[line] ?? ""}`);
    newLines += newTo - newFrom;
  }
  copy(Math.min(before.length, at + CONTEXT_LINES));
  const oldLines = at - start;
  return {
    oldStart: oldLines === 0 ? start : start + 1,
    oldLines,
    newStart: newLines === 0 ? newStart : newStart + 1,
    newLines,
    lines,
  };
}

/** "from CRLF to LF", empty when only some lines switch, undefined when none does. */
function endingsChange(
  before: TextLines,
  after: TextLines,
  hasMovedEnding: boolean,
): string | undefined {
  const from = endingStyle(before.isCrlf);
  const to = endingStyle(after.isCrlf);
  if (from !== undefined && to !== undefined && from !== to) return `from ${from} to ${to}`;
  return hasMovedEnding ? "" : undefined;
}

function endingStyle(isCrlf: readonly boolean[]): string | undefined {
  if (isCrlf.length === 0) return undefined;
  if (isCrlf.every(Boolean)) return "CRLF";
  return isCrlf.some(Boolean) ? "mixed" : "LF";
}

function finalNewlineChange(oldText: string, newText: string): string | undefined {
  const isFinished = (text: string): boolean => text === "" || text.endsWith("\n");
  const adds = (from: string, to: string): boolean =>
    !isFinished(from) && (to === `${from}\n` || to === `${from}\r\n`);
  if (adds(oldText, newText)) return "Only the newline at the end of the file is added";
  if (adds(newText, oldText)) return "Only the newline at the end of the file is removed";
  return undefined;
}
