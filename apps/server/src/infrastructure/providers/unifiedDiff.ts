/** One `@@` block. A start is the line before the block when that side has no lines, as in git. */
export interface DiffHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  /** Each begins with " ", "-", "+" or, for a missing final newline, "\". */
  lines: readonly string[];
}

export interface BoundedDiff {
  diff: string;
  /** Lines were left out to keep the diff under its size limit. */
  truncated: boolean;
}

/** Neighbouring lines with the same mark. `oldLine` and `newLine` are the numbers it starts at. */
interface Run {
  mark: string;
  lines: string[];
  size: number;
  oldLine: number;
  newLine: number;
  startsHunk: boolean;
}

export const DIFF_MAX = 200_000;
const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;
const SMALLEST_SHARE = 400;
/** Enough for the two `@@` lines a cut run can need. */
const HEADER_ROOM = 150;
const LINE_NOTE_ROOM = 50;
const LINE_WORDS: Record<string, string> = { "-": "removed", "+": "added" };

/**
 * Writes hunks as one unified diff. A diff that is too large loses the end of its long runs
 * instead of everything after some point, so every place that changes stays visible. What is
 * missing is said in words after the next `@@`: the format allows text there, and the line
 * numbers of what follows stay right.
 */
export function renderDiff(
  header: string,
  hunks: readonly DiffHunk[],
  note: string = "",
): BoundedDiff {
  const whole = hunks.map((hunk, index) => hunkText(hunk, index === 0 ? note : "")).join("");
  const room = DIFF_MAX - header.length;
  return whole.length <= room
    ? { diff: header + whole, truncated: false }
    : { diff: header + cutHunks(hunks, note, room), truncated: true };
}

/** The same limit for a diff that arrives as text. */
export function limitDiff(diff: string): BoundedDiff {
  if (diff.length <= DIFF_MAX) return { diff, truncated: false };
  const header: string[] = [];
  const hunks: (DiffHunk & { lines: string[] })[] = [];
  for (const line of diff.replace(/\n$/, "").split("\n")) {
    const match = HUNK_HEADER.exec(line);
    if (match !== null) {
      const [oldStart = 0, oldLines = 1, newStart = 0, newLines = 1] = match
        .slice(1)
        .map((part: string | undefined) => (part === undefined ? undefined : Number(part)));
      hunks.push({ oldStart, oldLines, newStart, newLines, lines: [] });
    } else {
      (hunks.at(-1)?.lines ?? header).push(line);
    }
  }
  return hunks.length === 0
    ? { diff: Buffer.from(diff.slice(0, DIFF_MAX)).toString(), truncated: true }
    : renderDiff(header.map((line) => `${line}\n`).join(""), hunks);
}

function hunkText(hunk: DiffHunk, note: string): string {
  const { oldStart, oldLines, newStart, newLines, lines } = hunk;
  const heading = note === "" ? "" : ` ${note}`;
  const body = lines.length === 0 ? "" : `${lines.join("\n")}\n`;
  return `@@ -${oldStart},${oldLines} +${newStart},${newLines} @@${heading}\n${body}`;
}

function cutHunks(hunks: readonly DiffHunk[], firstNote: string, space: number): string {
  const runs = hunks.flatMap(runsOf);
  const room = space - HEADER_ROOM;
  const sizes = runs.map((run) => run.size);
  const share = Math.max(SMALLEST_SHARE, fairShare(sizes, room - HEADER_ROOM * runs.length));
  const parts: { at: Run; note: string; lines: string[] }[] = [];
  let used = 0;
  for (const [index, run] of runs.entries()) {
    if (used + Math.min(run.size, share) + HEADER_ROOM > room) {
      const changed = runs.slice(index).filter(({ mark }) => mark !== " ");
      const count = changed.reduce((sum, { lines }) => sum + lines.length, 0);
      parts.push({ at: run, note: leftOut(count, "changed"), lines: [] });
      break;
    }
    if (run.startsHunk) parts.push({ at: run, note: index === 0 ? firstNote : "", lines: [] });
    const kept = fitLines(run.lines, share);
    for (const line of kept) parts.at(-1)?.lines.push(line);
    used += sizeOf(kept) + HEADER_ROOM;
    const missing = run.lines.length - kept.length;
    if (missing > 0) {
      parts.push({ at: endOf(run), note: leftOut(missing, LINE_WORDS[run.mark]), lines: [] });
    }
  }
  return parts.map(({ at, note, lines }) => hunkText(hunkAt(at, lines), note)).join("");
}

function runsOf(hunk: DiffHunk): Run[] {
  const runs: Run[] = [];
  let oldLine = hunk.oldLines === 0 ? hunk.oldStart + 1 : hunk.oldStart;
  let newLine = hunk.newLines === 0 ? hunk.newStart + 1 : hunk.newStart;
  for (const line of hunk.lines) {
    const mark = line.charAt(0) || " ";
    const last = runs.at(-1);
    if (last !== undefined && (mark === last.mark || mark === "\\")) {
      last.lines.push(line);
      last.size += line.length + 1;
    } else {
      const startsHunk = last === undefined;
      runs.push({ mark, lines: [line], size: line.length + 1, oldLine, newLine, startsHunk });
    }
    if (mark === " " || mark === "-") oldLine += 1;
    if (mark === " " || mark === "+") newLine += 1;
  }
  return runs;
}

function endOf(run: Run): Run {
  const count = run.lines.filter((line) => !line.startsWith("\\")).length;
  return {
    ...run,
    oldLine: run.oldLine + (run.mark === "+" ? 0 : count),
    newLine: run.newLine + (run.mark === "-" ? 0 : count),
  };
}

function hunkAt({ oldLine, newLine }: Run, lines: readonly string[]): DiffHunk {
  const count = (other: string): number =>
    lines.filter((line) => !line.startsWith(other) && !line.startsWith("\\")).length;
  const oldLines = count("+");
  const newLines = count("-");
  return {
    oldStart: oldLines === 0 ? oldLine - 1 : oldLine,
    oldLines,
    newStart: newLines === 0 ? newLine - 1 : newLine,
    newLines,
    lines,
  };
}

/** The lines from the start that fit, or the start of the first one when it alone is too long. */
function fitLines(lines: readonly string[], room: number): string[] {
  let used = 0;
  let count = 0;
  for (const line of lines) {
    used += line.length + 1;
    if (used > room) break;
    count += 1;
  }
  if (count > 0) return lines.slice(0, count);
  const [first = ""] = lines;
  const shown = room - LINE_NOTE_ROOM;
  return [`${first.slice(0, shown)}… (${counted(first.length - shown)} more characters)`];
}

/** The size every run may have so that all of them together fit: short ones leave room to long. */
function fairShare(sizes: readonly number[], room: number): number {
  let rest = room;
  for (const [index, size] of [...sizes].sort((a, b) => a - b).entries()) {
    const share = Math.floor(rest / (sizes.length - index));
    if (size > share) return share;
    rest -= size;
  }
  return room;
}

function sizeOf(lines: readonly string[]): number {
  return lines.reduce((sum, line) => sum + line.length + 1, 0);
}

function leftOut(count: number, word: string = "unchanged"): string {
  return `${counted(count)} ${word} line${count === 1 ? "" : "s"} left out`;
}

function counted(count: number): string {
  return count.toLocaleString("en-US");
}
