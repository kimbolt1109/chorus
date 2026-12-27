import { PROJECT_FACTS_HEADING, type ProjectFact, type ProjectFactLine } from "@chorus/core";

/** How many lines around a change the owner sees, and how much of each. */
const CONTEXT_LINES = 2;
const CONTEXT_WIDTH = 160;
/** A longer line is no heading of ours and no copy of a fact; some patterns are slow on one. */
const LONG_LINE = 1_000;

const FENCE = /^\s*(?:(?:[-*+]|\d+[.)])\s+)?(`{3,}(?=[^`]*$)|~{3,})/;
const ATX_HEADING = /^ {0,3}#{1,6}[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/;
const ANY_ATX = /^ {0,3}#{1,6}(?:[ \t]|$)/;
const UNDERLINE = /^ {0,3}(?:=+|-+)[ \t]*$/;
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const ITEM = /^( *)([-*+])[ \t]+\S/;
/** Starts something of its own right below a list entry: a comment, a tag, a quote or a number. */
const NOT_ITS_TEXT = /^ ?(?:[<>]|\d+[.)][ \t])/;
/** The end of a block that a tool or the owner keeps in the file, such as "<!-- END RULES -->". */
const BLOCK_END = /^ {0,3}(?:<\/[a-z][\w-]*>|<!--\s*(?:\/.*|.*\bend\b.*)-->)[ \t]*$/i;
const DATED = /^(.*\S)\s*\((\d{4}-\d{2}-\d{2})\)$/;

/** A line with the ending it has, so that joining the lines gives the file back. */
interface Line {
  readonly text: string;
  readonly end: string;
}

interface Heading {
  readonly at: number;
  /** The first line below the heading; an underlined one takes two. */
  readonly below: number;
  readonly title: string;
}

interface Layout {
  readonly lines: readonly Line[];
  readonly headings: readonly Heading[];
  /** Lines of code blocks and HTML comments, which hold no headings and no facts. */
  readonly hidden: ReadonlySet<number>;
  /** Where a block starts that is never closed: everything from there on is hidden. */
  readonly openFrom: number | null;
}

interface Entry {
  readonly at: number;
  readonly count: number;
  readonly indent: string;
  readonly marker: string;
  readonly lines: readonly string[];
}

/** A changed file, and the lines that show the change. */
export interface FileEdit {
  readonly text: string;
  readonly firstLine: number;
  readonly lines: ProjectFactLine[];
}

/** The facts under the heading, in the order of the file. */
export function readFacts(text: string): Omit<ProjectFact, "file" | "isOld">[] {
  return entriesOf(readLayout(text)).map((entry) => {
    const [, body = "", date = ""] = DATED.exec(wordsOf(entry)) ?? [];
    return {
      source: entry.lines.join("\n"),
      ...(isDay(date) ? { text: body, addedOn: date } : { text: wordsOf(entry), addedOn: null }),
    };
  });
}

/**
 * The file with `line` as the last fact, below a new heading at the end when it has none. Null when
 * that place is in a code block or comment that is never closed, where no agent would read it.
 */
export function addFact(text: string, line: string): FileEdit | null {
  const layout = readLayout(text);
  const { lines } = layout;
  const section = factsSection(layout);
  const last = entriesOf(layout).at(-1);
  if (last !== undefined) {
    return insert(layout, last.at + last.count, [`${last.indent}${last.marker} ${line}`]);
  }
  if (section === null) {
    const isBlank = (lines.at(-1)?.text ?? "").trim() === "";
    const heading = [...(isBlank ? [] : [""]), `## ${PROJECT_FACTS_HEADING}`, ""];
    return insert(layout, lines.length, [...heading, `- ${line}`]);
  }
  let at = section.to;
  const isPassed = (line: string): boolean =>
    line.trim() === "" || (line.length <= LONG_LINE && BLOCK_END.test(line));
  while (at > section.from && isPassed(lines[at - 1]?.text ?? "")) at -= 1;
  const touchesNext = (lines[at]?.text ?? "").trim() !== "";
  return insert(layout, at, ["", `- ${line}`, ...(touchesNext ? [""] : [])]);
}

/** The file without the fact whose lines are exactly `source`; null when it has no such fact. */
export function removeFact(text: string, source: string): FileEdit | null {
  const layout = readLayout(text);
  const entry = entriesOf(layout).find(({ lines }) => lines.join("\n") === source);
  return entry === undefined ? null : replace(layout.lines, entry.at, entry.count, []);
}

export function hasFactsHeading(text: string): boolean {
  return factsSection(readLayout(text)) !== null;
}

/** The text without its code blocks and comments. */
export function visibleText(text: string): string {
  const { lines, hidden } = readLayout(text);
  return lines
    .filter((_line, at) => !hidden.has(at))
    .map((line) => line.text)
    .join("\n");
}

/** Whether a line or a fact of the file has the same words as `fact`, whatever its date. */
export function hasLine(text: string, fact: string): boolean {
  const layout = readLayout(text);
  const wanted = comparable(fact);
  const says = (line: string): boolean => {
    if (line.length > LONG_LINE) return false;
    const words = line.replace(/^[\s\uFEFF]*(?:[-*+]\s+)?/, "").trim();
    // A date at the end is the day of the fact or a part of its words.
    return [words, DATED.exec(words)?.[1] ?? words].some((one) => comparable(one) === wanted);
  };
  return (
    layout.lines.some((line, at) => !layout.hidden.has(at) && says(line.text)) ||
    entriesOf(layout).some((entry) => says(wordsOf(entry)))
  );
}

function comparable(words: string): string {
  return words
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[.!;]+$/, "")
    .toLowerCase();
}

function wordsOf(entry: Entry): string {
  return entry.lines
    .map((line, index) => (index === 0 ? line.replace(/^ *[-*+][ \t]+/, "") : line).trim())
    .filter((line) => line !== "")
    .join(" ");
}

function isDay(date: string): boolean {
  const time = Date.parse(`${date}T00:00:00Z`);
  return !Number.isNaN(time) && new Date(time).toISOString().startsWith(date);
}

function insert(layout: Layout, at: number, added: readonly string[]): FileEdit | null {
  if (layout.openFrom !== null && at > layout.openFrom) return null;
  return replace(layout.lines, at, 0, added);
}

function replace(
  lines: readonly Line[],
  at: number,
  count: number,
  added: readonly string[],
): FileEdit {
  const before = lines.slice(0, at);
  const after = lines.slice(at + count);
  const above = before.at(-1);
  const end = above?.end || lines.find((line) => line.end !== "")?.end || "\n";
  const fresh = added.map((text) => ({ text, end }));
  if (above?.end === "" && fresh.length > 0) {
    // The file has no last line ending, and keeps having none.
    before[before.length - 1] = { ...above, end };
    fresh[fresh.length - 1] = { text: added.at(-1) ?? "", end: "" };
  }
  const leading = before.slice(-CONTEXT_LINES);
  return {
    text: [...before, ...fresh, ...after].map((line) => line.text + line.end).join(""),
    firstLine: at - leading.length + 1,
    lines: [
      ...leading.map(contextLine),
      ...lines
        .slice(at, at + count)
        .map((line): ProjectFactLine => ({ kind: "removed", text: line.text })),
      ...fresh.map((line): ProjectFactLine => ({ kind: "added", text: line.text })),
      ...after.slice(0, CONTEXT_LINES).map(contextLine),
    ],
  };
}

function contextLine({ text }: Line): ProjectFactLine {
  const shown = text.replace(/^\uFEFF/, "");
  const isLong = shown.length > CONTEXT_WIDTH;
  return { kind: "same", text: isLong ? `${shown.slice(0, CONTEXT_WIDTH - 1)}…` : shown };
}

function splitLines(text: string): Line[] {
  const lines: Line[] = [];
  for (const [whole, body = "", end = ""] of text.matchAll(/([^\r\n]*)(\r\n|\r|\n|$)/g)) {
    if (whole !== "") lines.push({ text: body, end });
  }
  return lines;
}

function readLayout(text: string): Layout {
  const lines = splitLines(text);
  const headings: Heading[] = [];
  const hidden = new Set<number>();
  let isEnd: ((line: string) => boolean) | null = null;
  let openFrom = 0;
  lines.forEach((line, at) => {
    const shown = line.text.replace(/^\uFEFF/, "");
    if (isEnd !== null) {
      hidden.add(at);
      if (isEnd(shown)) isEnd = null;
      return;
    }
    isEnd = blockEnd(shown);
    if (isEnd !== null) {
      hidden.add(at);
      openFrom = at;
      return;
    }
    const isUnderlined =
      /^[^\s>]/.test(shown) &&
      !ITEM.test(shown) &&
      !ANY_ATX.test(shown) &&
      !UNDERLINE.test(shown) &&
      UNDERLINE.test(lines[at + 1]?.text ?? "");
    if (isUnderlined) headings.push({ at, below: at + 2, title: shown.trim() });
    else if (ANY_ATX.test(shown)) {
      headings.push({
        at,
        below: at + 1,
        title: ATX_HEADING.exec(shown.slice(0, LONG_LINE))?.[1] ?? "",
      });
    }
  });
  return { lines, headings, hidden, openFrom: isEnd === null ? null : openFrom };
}

/** When the line opens a code block or a comment: what the line looks like that ends it. */
function blockEnd(line: string): ((line: string) => boolean) | null {
  const fence = FENCE.exec(line)?.[1];
  if (fence !== undefined) {
    const mark = fence.charAt(0);
    const closing = new RegExp(`^\\s*\\${mark}{${fence.length},}\\s*$`);
    return (next) => closing.test(next);
  }
  if (/^ {0,3}<!--/.test(line) && !line.includes("-->")) return (next) => next.includes("-->");
  return null;
}

function factsSection({ headings, lines }: Layout): { from: number; to: number } | null {
  const wanted = PROJECT_FACTS_HEADING.toLowerCase();
  const index = headings.findIndex(
    ({ title }) => title.replace(/:$/, "").trim().toLowerCase() === wanted,
  );
  const heading = headings[index];
  if (heading === undefined) return null;
  return { from: heading.below, to: headings[index + 1]?.at ?? lines.length };
}

function entriesOf(layout: Layout): Entry[] {
  const section = factsSection(layout);
  if (section === null) return [];
  const found: { at: number; last: number; indent: string; marker: string }[] = [];
  let isOpen = false;
  let afterBlank = false;
  for (let at = section.from; at < section.to; at += 1) {
    const text = layout.lines[at]?.text ?? "";
    if (text.trim() === "") {
      afterBlank = true;
      continue;
    }
    const isPlain = !layout.hidden.has(at) && !RULE.test(text);
    const item = isPlain ? ITEM.exec(text) : null;
    const goesOn =
      /^(?: {2}|\t)/.test(text) || (isPlain && !afterBlank && !NOT_ITS_TEXT.test(text));
    const last = found.at(-1);
    if (item !== null && (item[1] ?? "").length <= (found[0]?.indent.length ?? 3)) {
      found.push({ at, last: at, indent: item[1] ?? "", marker: item[2] ?? "-" });
      isOpen = true;
    } else if (last !== undefined && isOpen && goesOn) {
      last.last = at;
    } else isOpen = false;
    afterBlank = false;
  }
  return found.map(({ at, last, indent, marker }) => ({
    at,
    count: last - at + 1,
    indent,
    marker,
    lines: layout.lines.slice(at, last + 1).map((line) => line.text),
  }));
}
