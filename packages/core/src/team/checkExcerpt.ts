/**
 * The part of a failing check's output worth reading when all of it is too much: its end, where most
 * tools sum up, and the places where failures begin.
 */

import { namesAFailure, tellsOfAPass, withoutColours } from "./checkLines.js";

/** A longer line is cut after this much, unless there is room for its end; the rest is not looked at. */
const LINE_CHARS = 400;
/** A line longer than this that names a failure is a report of its own, as from `eslint -f json`. */
const REPORT_CHARS = 2_000;
const CUT_MARK = "...";
const SHORTENED_CHARS = LINE_CHARS + CUT_MARK.length;
/** What "(n lines left out)" and its line break take at most; each separate piece may need one. */
const NOTE_COST = 28;
const END_SHARE = 0.75;
const LINES_AFTER_A_FAILURE = 4;
/** A failure repeated more often than this waits until the others are shown. */
const COMMON_ABOVE = 12;
/** The last lines of a stream are never skipped: they may be the only trace of a test that hangs. */
const NEVER_SKIPPED = 3;
/** Too little to be worth another place. */
const MIN_LEFT = 60;

const LEFT_OUT = /^\((\d+) lines? left out\)$/;

export interface CheckExcerpt {
  text: string;
  /** Something of the output is not in `text`. */
  cut: boolean;
  /** Where stderr begins in `text`; absent when it holds only one stream. */
  stderrStart?: number;
}

/** A run of a check command, with as much of its output as the reader has room for. */
export interface CheckOutput {
  command: string;
  passed: boolean;
  tail: string;
  /** `tail` is not all of the output. Absent on checks stored before it was noted. */
  cut?: boolean;
  /** Where stderr begins in `tail`. */
  stderrStart?: number;
}

/** What to call the output of a check: its end, or an excerpt that says what it leaves out. */
export function outputLabel({ passed, cut }: Pick<CheckOutput, "passed" | "cut">): string {
  return !passed && cut === true ? "Output, shortened" : "Last output";
}

/** The same check with at most `budget` characters of output: a passed one just keeps its end. */
export function shortenCheck(check: CheckOutput, budget: number): CheckOutput {
  const { command, passed, tail } = check;
  if (passed) return { command, passed, tail: tail.slice(-budget) };
  const { text, cut, stderrStart } = checkExcerpt(tail, budget, check.stderrStart);
  return {
    command,
    passed,
    tail: text,
    ...(cut || check.cut === true ? { cut: true } : {}),
    ...(stderrStart === undefined ? {} : { stderrStart }),
  };
}

/**
 * At most `budget` characters of `output`. `stderrStart` is where stderr begins in it: without it a
 * talkative stderr would push the end of stdout out of view.
 */
export function checkExcerpt(output: string, budget: number, stderrStart?: number): CheckExcerpt {
  const at = stderrStart ?? 0;
  const hasTwo = at > 0 && at < output.length;
  const stdout = linesOf(hasTwo ? output.slice(0, at).replace(/\r?\n$/, "") : output);
  const lines = hasTwo ? [...stdout, ...linesOf(output.slice(at))] : stdout;
  const split = stdout.length;
  const whole = lines.join("\n");
  if (whole.length <= budget) {
    const start = stdout.reduce((sum, line) => sum + line.length + 1, 0);
    return { text: whole, cut: false, ...(split < lines.length ? { stderrStart: start } : {}) };
  }
  return print(lines, choose(lines, split, budget), split);
}

function linesOf(text: string): string[] {
  return withoutColours(text)
    .split(/\r\n|\r|\n/)
    .map((line) => line.trimEnd());
}

interface Choice {
  /** 1 for each line to show. */
  kept: Uint8Array;
  /** How much of the end of a line that is cut there is room for. */
  ends: Map<number, number>;
}

function choose(lines: readonly string[], split: number, budget: number): Choice {
  const count = lines.length;
  const isOldNote = lines.map((line) => LEFT_OUT.test(line));
  const streams = split < count ? [lines.slice(0, split), lines.slice(split)] : [lines];
  const isSkipped = streams.flatMap(passedLines).map((passed, i) => passed || isOldNote[i]!);
  const kept = new Uint8Array(count);
  const ends = new Map<number, number>();
  let left = budget - NOTE_COST;

  const price = (i: number): number => {
    const before = i > 0 && kept[i - 1] === 1;
    const after = i === count - 1 || kept[i + 1] === 1;
    // A line between two pieces joins them and saves a note.
    const joins = before && after && i < count - 1;
    return costOf(lines[i]!) + (joins ? -NOTE_COST : before || after ? 0 : NOTE_COST);
  };
  const add = (i: number, reserve = 0): boolean => {
    const cost = price(i);
    if (left - cost < reserve) return false;
    kept[i] = 1;
    left -= cost;
    return true;
  };
  /** Shows more of the end of a line that is cut, until `reserve` is all that is left. */
  const widen = (i: number, reserve: number): void => {
    const shown = ends.get(i) ?? 0;
    const missing = lines[i]!.length - SHORTENED_CHARS - shown;
    const more = Math.min(missing, left - reserve);
    if (more <= 0) return;
    ends.set(i, shown + more);
    left -= more;
  };
  /** The lines above `to`, the last one first, until `reserve` is all that is left. */
  const takeEnd = (from: number, to: number, reserve: number): void => {
    for (let i = to - 1; i >= from; i -= 1) {
      if (isSkipped[i]) continue;
      if (!add(i, reserve)) return;
      if (isReport(lines[i]!)) widen(i, reserve);
    }
  };
  /** Upwards from `last`, until `reserve` is all that is left. */
  const extendEnd = (last: number, reserve: number): void => {
    for (let i = last; i >= 0; i -= 1) {
      if (kept[i] === 0 && !isSkipped[i] && !add(i, reserve)) return;
    }
  };

  const end = budget * END_SHARE;
  if (split === count) {
    takeEnd(0, count, left - end);
  } else {
    const worth = (from: number, to: number): number => {
      let sum = 0;
      for (let i = from; i < to; i += 1) {
        if (!isSkipped[i]) sum += isReport(lines[i]!) ? lines[i]!.length + 1 : costOf(lines[i]!);
      }
      return sum;
    };
    const stdoutShare = Math.min(worth(0, split), Math.max(end / 2, end - worth(split, count)));
    takeEnd(split, count, left - (end - stdoutShare));
    takeEnd(0, split, left - stdoutShare);
  }

  for (const i of failuresIn(lines, isSkipped, kept)) {
    if (left < MIN_LEFT) break;
    if (kept[i] === 1 || !add(i)) continue;
    for (let j = i + 1; j < count && j <= i + LINES_AFTER_A_FAILURE; j += 1) {
      if (isSkipped[j] || (kept[j] === 0 && !add(j))) break;
    }
  }

  for (let i = count - 1; i >= 0 && left >= MIN_LEFT; i -= 1) {
    if (kept[i] === 1) widen(i, 0);
  }

  const growEnds = (): void => {
    if (split < count) extendEnd(split - 1, left / 2);
    extendEnd(count - 1, 0);
  };
  growEnds();
  isOldNote.forEach((isNote, i) => (isSkipped[i] = isNote));
  growEnds();
  return { kept, ends };
}

function costOf(line: string): number {
  return Math.min(line.length, SHORTENED_CHARS) + 1;
}

function isReport(line: string): boolean {
  return line.length > REPORT_CHARS && namesAFailure(line.slice(0, LINE_CHARS).trim());
}

function passedLines(stream: readonly string[]): boolean[] {
  const passed = stream.map((line) => tellsOfAPass(line.slice(0, LINE_CHARS)));
  let spared = 0;
  for (let i = stream.length - 1; i >= 0 && spared < NEVER_SKIPPED; i -= 1) {
    if (stream[i] === "") continue;
    passed[i] = false;
    spared += 1;
  }
  return passed;
}

/** Lines that name a failure and are not shown yet, those of a very common shape last. */
function failuresIn(
  lines: readonly string[],
  isSkipped: readonly boolean[],
  kept: Uint8Array,
): number[] {
  const seen = new Map<string, number>();
  const found: Array<{ index: number; shape: string }> = [];
  lines.forEach((line, index) => {
    const start = line.slice(0, LINE_CHARS).trim();
    if (isSkipped[index] || !namesAFailure(start)) return;
    const shape = shapeOf(start);
    seen.set(shape, (seen.get(shape) ?? 0) + 1);
    if (kept[index] === 0) found.push({ index, shape });
  });
  const isCommon = ({ shape }: { shape: string }) => (seen.get(shape) ?? 0) > COMMON_ABOVE;
  return [...found.filter((line) => !isCommon(line)), ...found.filter(isCommon)].map(
    ({ index }) => index,
  );
}

function shapeOf(line: string): string {
  return line
    .replace(/"[^"]*"|'[^']*'|`[^`]*`/g, "Q")
    .replace(/\d+/g, "0")
    .replace(/\s+/g, " ")
    .trim();
}

function print(lines: readonly string[], { kept, ends }: Choice, split: number): CheckExcerpt {
  const printed: string[] = [];
  let length = 0;
  let stderrStart: number | undefined;
  let leftOut = 0;
  const say = (line: string): void => {
    printed.push(line);
    length += line.length + 1;
  };
  const closeGap = (): void => {
    if (leftOut > 0) say(`(${leftOut} ${leftOut === 1 ? "line" : "lines"} left out)`);
    leftOut = 0;
  };
  lines.forEach((line, i) => {
    if (kept[i] === 0) {
      leftOut += Number(LEFT_OUT.exec(line)?.[1] ?? 1);
      return;
    }
    closeGap();
    if (i >= split && length > 0) stderrStart ??= length;
    say(shortLine(line, ends.get(i) ?? 0));
  });
  closeGap();
  return {
    text: printed.join("\n"),
    cut: true,
    ...(stderrStart === undefined ? {} : { stderrStart }),
  };
}

/** The start of a line that is too long, and as much of its end as there is room for. */
function shortLine(line: string, endChars: number): string {
  if (line.length <= SHORTENED_CHARS + endChars) return line;
  // Never half of a character that takes two places.
  const start = line.slice(0, LINE_CHARS).replace(/[\uD800-\uDBFF]$/, "");
  const end = line.slice(line.length - endChars).replace(/^[\uDC00-\uDFFF]/, "");
  return start + CUT_MARK + end;
}
