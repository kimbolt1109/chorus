import type { AnsiStyler } from "./ansi.js";
import { charWidth, cleanText, stripAnsi, truncateText, visibleWidth } from "./ansi.js";
import { highlightCode } from "./codeHighlight.js";
import { band } from "./rows.js";
import type { Palette } from "./theme.js";

export interface MarkdownOptions {
  readonly width: number;
  readonly styler: AnsiStyler;
  readonly palette: Palette;
  /** Prefix every line, already styled if it should be coloured. */
  readonly indent?: string;
}

type Style = (text: string) => string;

interface Segment {
  readonly text: string;
  readonly style: Style;
}

interface Word {
  readonly text: string;
  readonly style: Style;
  readonly spaceBefore: boolean;
}

function plain(): Style {
  return (text) => text;
}

/** Splits one line of markdown into styled runs: code, emphasis, links and bare URLs. */
export function inlineSegments(line: string, styler: AnsiStyler, palette: Palette): Segment[] {
  const segments: Segment[] = [];
  const nothing = plain();
  const code: Style = (text) => styler.fgHex(palette.code, text);
  const strong: Style = (text) => styler.bold(text);
  const emphasis: Style = (text) => styler.italic(text);
  const muted: Style = (text) => styler.dim(text);

  let index = 0;
  let buffer = "";
  const flush = (): void => {
    if (buffer !== "") {
      segments.push({ text: buffer, style: nothing });
      buffer = "";
    }
  };

  while (index < line.length) {
    const rest = line.slice(index);

    const codeSpan = /^`([^`]+)`/.exec(rest);
    if (codeSpan !== null) {
      flush();
      segments.push({ text: codeSpan[1] ?? "", style: code });
      index += codeSpan[0].length;
      continue;
    }

    const link = /^\[([^\]]+)\]\(([^)\s]+)\)/.exec(rest);
    if (link !== null) {
      flush();
      segments.push({ text: link[1] ?? "", style: nothing });
      segments.push({ text: ` (${link[2] ?? ""})`, style: muted });
      index += link[0].length;
      continue;
    }

    const bold = /^(\*\*|__)(.+?)\1/.exec(rest);
    if (bold !== null) {
      flush();
      segments.push({ text: bold[2] ?? "", style: strong });
      index += bold[0].length;
      continue;
    }

    const italic = /^(\*|_)([^*_]+?)\1/.exec(rest);
    if (italic !== null) {
      flush();
      segments.push({ text: italic[2] ?? "", style: emphasis });
      index += italic[0].length;
      continue;
    }

    const strike = /^~~(.+?)~~/.exec(rest);
    if (strike !== null) {
      flush();
      segments.push({ text: strike[1] ?? "", style: muted });
      index += strike[0].length;
      continue;
    }

    const url = /^https?:\/\/[^\s)]+/.exec(rest);
    if (url !== null && url[0].length > 0) {
      flush();
      segments.push({ text: url[0], style: muted });
      index += url[0].length;
      continue;
    }

    buffer += line[index];
    index += 1;
  }
  flush();
  return segments.length > 0 ? segments : [{ text: "", style: nothing }];
}

function wordsOf(segments: readonly Segment[]): Word[] {
  const words: Word[] = [];
  let spaceBefore = false;
  for (const segment of segments) {
    const parts = segment.text.split(/(\s+)/);
    for (const part of parts) {
      if (part === "") continue;
      if (/^\s+$/.test(part)) {
        spaceBefore = true;
        continue;
      }
      words.push({ text: part, style: segment.style, spaceBefore });
      spaceBefore = false;
    }
  }
  return words;
}

function hardSplit(word: Word, width: number): Word[] {
  const chunks: Word[] = [];
  let current = "";
  let used = 0;
  for (const ch of word.text) {
    const cells = charWidth(ch.codePointAt(0) ?? 0);
    if (current !== "" && used + cells > width) {
      chunks.push({ text: current, style: word.style, spaceBefore: false });
      current = ch;
      used = cells;
      continue;
    }
    current += ch;
    used += cells;
  }
  if (current !== "") chunks.push({ text: current, style: word.style, spaceBefore: false });
  return chunks;
}

/** Greedy word wrap over styled runs; the returned lines already carry their escapes. */
export function wrapSegments(
  segments: readonly Segment[],
  width: number,
  indent: string,
  indentWidth: number,
  continuation: string = indent,
): string[] {
  const usable = Math.max(1, width - indentWidth);
  const words = wordsOf(segments);
  if (words.length === 0) return [indent.trimEnd()];

  const lines: string[] = [];
  let line = "";
  let used = 0;
  let prefix = indent;

  const pushLine = (): void => {
    lines.push(prefix + line);
    line = "";
    used = 0;
    prefix = continuation;
  };

  for (const word of words) {
    const wordWidth = visibleWidth(word.text);
    const gap = word.spaceBefore && used > 0 ? 1 : 0;
    if (used > 0 && used + gap + wordWidth > usable) pushLine();
    if (wordWidth > usable) {
      if (line !== "") pushLine();
      const chunks = hardSplit(word, usable);
      chunks.forEach((chunk, position) => {
        if (position > 0) pushLine();
        line = chunk.style(chunk.text);
        used = visibleWidth(chunk.text);
      });
      continue;
    }
    if (line !== "" && word.spaceBefore) line += " ";
    line += word.style(word.text);
    used = visibleWidth(stripAnsi(line));
  }
  pushLine();
  return lines;
}

const FENCE = /^\s*```(.*)$/;
const TABLE_SEPARATOR = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/;

/** Splits a markdown table row into trimmed cells, ignoring an outer leading/trailing pipe. */
export function parseTableRow(line: string): string[] {
  const trimmed = line.trim();
  const body = trimmed.startsWith("|") ? trimmed.slice(1) : trimmed;
  const clean = body.endsWith("|") ? body.slice(0, -1) : body;
  const cells: string[] = [];
  let current = "";
  let escaped = false;
  for (const ch of clean) {
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      continue;
    }
    if (ch === "|") {
      cells.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

type TableAlign = "left" | "center" | "right";

function parseTableAlign(separatorLine: string): TableAlign[] {
  return parseTableRow(separatorLine).map((cell) => {
    const left = cell.startsWith(":");
    const right = cell.endsWith(":");
    if (left && right) return "center";
    if (right) return "right";
    return "left";
  });
}

function cellText(cell: string, styler: AnsiStyler, palette: Palette, strong: boolean): string {
  const segments = inlineSegments(cell, styler, palette);
  const joined = segments.map((segment) => segment.style(segment.text)).join("");
  return strong ? styler.bold(joined) : joined;
}

function padCell(styled: string, visible: number, target: number, align: TableAlign): string {
  const gap = Math.max(0, target - visible);
  if (align === "right") return " ".repeat(gap) + styled;
  if (align === "center") {
    const left = Math.floor(gap / 2);
    return " ".repeat(left) + styled + " ".repeat(gap - left);
  }
  return styled + " ".repeat(gap);
}

/**
 * Renders a markdown table with box-drawn grid borders (`┌┬┐ │ ├┼┤ └┴┘`), OpenCode's `grid` style.
 * Columns keep their natural width while the table fits; when it does not, the widest columns
 * shrink first. Long cell text truncates with an ellipsis.
 */
export function renderTable(
  header: readonly string[],
  rows: readonly (readonly string[])[],
  aligns: readonly TableAlign[],
  width: number,
  styler: AnsiStyler,
  palette: Palette,
): string[] {
  const columns = Math.max(header.length, ...rows.map((row) => row.length));
  if (columns <= 0) return [];
  const headers = Array.from({ length: columns }, (_, index) => header[index] ?? "");
  const body = rows.map((row) => Array.from({ length: columns }, (_, index) => row[index] ?? ""));

  const plainCell = (cell: string): string => cellText(cell, styler, palette, false);
  const natural = Array.from({ length: columns }, (_, column) => {
    const widths = [headers[column] ?? "", ...body.map((row) => row[column] ?? "")].map((cell) =>
      visibleWidth(plainCell(cell)),
    );
    return Math.max(3, ...widths);
  });

  // Width taken by borders and one-cell padding on both sides: 3 cells per column plus 1.
  const chrome = columns * 3 + 1;
  const available = Math.max(columns * 4 + 1, Math.floor(width));
  const widths = [...natural];
  let total = widths.reduce((sum, value) => sum + value, 0) + chrome;
  while (total > available) {
    let widest = 0;
    for (let index = 1; index < widths.length; index++) {
      if ((widths[index] ?? 0) > (widths[widest] ?? 0)) widest = index;
    }
    if ((widths[widest] ?? 0) <= 3) break;
    widths[widest] = (widths[widest] ?? 0) - 1;
    total -= 1;
  }

  const border = (left: string, join: string, right: string): string =>
    styler.fgHex(
      palette.border,
      left + widths.map((value) => "─".repeat(value + 2)).join(join) + right,
    );

  const formatRow = (cells: readonly string[], strong: boolean): string => {
    const painted = cells.map((cell, column) => {
      const styled = cellText(cell, styler, palette, strong);
      const truncated = truncateText(styled, widths[column] ?? 3);
      const used = visibleWidth(truncated);
      return padCell(truncated, used, widths[column] ?? 3, aligns[column] ?? "left");
    });
    const vertical = styler.fgHex(palette.border, "│");
    return vertical + painted.map((cell) => ` ${cell} `).join(vertical) + vertical;
  };

  const lines: string[] = [];
  lines.push(border("┌", "┬", "┐"));
  lines.push(formatRow(headers, true));
  lines.push(border("├", "┼", "┤"));
  for (const row of body) lines.push(formatRow(row, false));
  lines.push(border("└", "┴", "┘"));
  return lines;
}

/** Renders the subset of markdown that transcripts use, as styled terminal lines. */
export function renderMarkdown(text: string, options: MarkdownOptions): string[] {
  const { width, styler, palette } = options;
  const indent = options.indent ?? "";
  const indentWidth = visibleWidth(indent);
  const source = cleanText(text);
  const lines = source.split("\n");
  const out: string[] = [];
  let inFence = false;
  let language = "";

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] ?? "";
    const fence = FENCE.exec(line);
    if (fence !== null) {
      inFence = !inFence;
      if (inFence) language = (fence[1] ?? "").trim().toLowerCase();
      if (inFence && language !== "") out.push(indent + styler.fgHex(palette.dim, language));
      continue;
    }

    if (inFence) {
      // Code is cut at the column rather than reflowed, so indentation keeps its meaning.
      const room = Math.max(1, width - indentWidth - 2);
      const pieces = hardSplit({ text: line, style: plain(), spaceBefore: false }, room);
      for (const piece of pieces.length > 0 ? pieces : [{ text: "" }]) {
        const code = highlightCode(piece.text, language, styler, palette);
        out.push(
          indent +
            styler.fgHex(palette.border, "│") +
            band(styler, palette.raised, ` ${code}`, room + 1),
        );
      }
      continue;
    }

    // A markdown table: a header row with pipes followed by a separator row.
    const next = lines[index + 1] ?? "";
    if (!inFence && line.includes("|") && TABLE_SEPARATOR.test(next)) {
      const header = parseTableRow(line);
      const aligns = parseTableAlign(next);
      const rows: string[][] = [];
      let end = index + 2;
      while (end < lines.length) {
        const candidate = lines[end] ?? "";
        if (candidate.trim() === "" || !candidate.includes("|") || FENCE.test(candidate)) break;
        rows.push(parseTableRow(candidate));
        end += 1;
      }
      out.push(
        ...renderTable(header, rows, aligns, width - indentWidth, styler, palette).map(
          (row) => indent + row,
        ),
      );
      index = end - 1;
      continue;
    }

    if (line.trim() === "") {
      out.push(indent.trimEnd());
      continue;
    }

    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading !== null) {
      const level = (heading[1] ?? "#").length;
      const segments = inlineSegments(heading[2] ?? "", styler, palette);
      const style: Style = (text) =>
        styler.bold(styler.fgHex(level <= 2 ? palette.accent : palette.text, text));
      const styled = segments.map((segment) => ({
        ...segment,
        style: (text: string) => style(segment.style(text)),
      }));
      out.push(...wrapSegments(styled, width, indent, indentWidth));
      continue;
    }

    const bullet = /^(\s*)[-*+]\s+(.*)$/.exec(line);
    if (bullet !== null) {
      const depth = Math.floor((bullet[1] ?? "").length / 2);
      const prefix = `${"  ".repeat(depth)}${styler.fgHex(palette.accent, "•")} `;
      const segments = inlineSegments(bullet[2] ?? "", styler, palette);
      out.push(
        ...wrapSegments(
          segments,
          width,
          indent + prefix,
          indentWidth + visibleWidth(prefix),
          indent + " ".repeat(visibleWidth(prefix)),
        ),
      );
      continue;
    }

    const ordered = /^(\s*)(\d+[.)])\s+(.*)$/.exec(line);
    if (ordered !== null) {
      const depth = Math.floor((ordered[1] ?? "").length / 2);
      const prefix = `${"  ".repeat(depth)}${styler.dim(`${ordered[2] ?? "1."} `)}`;
      const segments = inlineSegments(ordered[3] ?? "", styler, palette);
      out.push(
        ...wrapSegments(
          segments,
          width,
          indent + prefix,
          indentWidth + visibleWidth(prefix),
          indent + " ".repeat(visibleWidth(prefix)),
        ),
      );
      continue;
    }

    const quote = /^>\s?(.*)$/.exec(line);
    if (quote !== null) {
      const segments = inlineSegments(quote[1] ?? "", styler, palette);
      out.push(...wrapSegments(segments, width, indent + styler.dim("│ "), indentWidth + 2));
      continue;
    }

    if (/^(-{3,}|\*{3,}|_{3,})$/.test(line.trim())) {
      out.push(indent + styler.dim("─".repeat(Math.max(1, width - indentWidth))));
      continue;
    }

    const segments = inlineSegments(line, styler, palette);
    out.push(...wrapSegments(segments, width, indent, indentWidth));
  }

  while (out.length > 0 && out[out.length - 1]?.trim() === "") out.pop();
  return out.length > 0 ? out : [indent.trimEnd()];
}

/** The plain text of rendered markdown, for tests and for measuring a card. */
export function markdownPlain(text: string, options: MarkdownOptions): string[] {
  return renderMarkdown(text, options).map((line) => stripAnsi(line));
}
