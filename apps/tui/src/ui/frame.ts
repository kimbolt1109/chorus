import {
  charWidth,
  hexToRgb,
  LINE_ERASE,
  moveCursor,
  padEndVisible,
  SCREEN_CLEAR,
  stripAnsi,
  truncateText,
  visibleWidth,
} from "./ansi.js";
import { diffRow } from "./cells.js";

/**
 * One painted screen: rows already fitted to `width` cells. A frame carries no cursor, so painting
 * it twice from the same state writes nothing the second time.
 */
export interface Frame {
  readonly rows: readonly string[];
  readonly width: number;
}

function sliceToWidth(row: string, width: number): string {
  if (visibleWidth(row) <= width) return row;
  return truncateText(row, width, "");
}

/** Fits one row to exactly `width` cells, keeping ANSI sequences intact. */
export function fitRow(row: string, width: number): string {
  const limit = Math.max(0, Math.floor(width));
  if (limit === 0) return "";
  return padEndVisible(sliceToWidth(row, limit), limit);
}

/** Builds a frame from arbitrary rows, clipping and padding each one to the screen width. */
export function createFrame(rows: readonly string[], width: number): Frame {
  const safeWidth = Math.max(1, Math.floor(width));
  return { rows: rows.map((row) => fitRow(row, safeWidth)), width: safeWidth };
}

/** Box drawing, blocks and marks with the ASCII character that keeps their meaning and width. */
const ASCII_FOLD: Readonly<Record<string, string>> = Object.fromEntries(
  [
    ["─═━╌", "-"],
    ["│║┃▌▐▏▎", "|"],
    ["╔╗╚╝╭╮╰╯┌┐└┘┬┴├┤┼", "+"],
    ["·•", "."],
    ["…", "."],
    ["●◆✦▸▣█", "*"],
    ["○◇▱░", "."],
    ["▰▓▒", "="],
    ["✓✔", "+"],
    ["✗✖", "x"],
    ["⚠", "!"],
    ["›❯→", ">"],
    ["←", "<"],
    ["↑", "^"],
    ["↓⏎", "v"],
    ["✎", "~"],
    ["⚙⎇", "+"],
    ["▀▄▊⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏", "*"],
    ["−", "-"],
    ["“”", '"'],
    ["‘’", "'"],
  ].flatMap(([glyphs, ascii]) => [...(glyphs ?? "")].map((glyph) => [glyph, ascii ?? "?"])),
);

/** Replaces the app's own drawing characters for a terminal or font that lacks them. */
export function foldToAscii(row: string): string {
  let out = "";
  for (const ch of row) out += ASCII_FOLD[ch] ?? ch;
  return out;
}

function sgr(prefix: 38 | 48, hex: string): string {
  const rgb = hexToRgb(hex);
  return rgb === null ? "" : `\x1b[${prefix};2;${rgb.r};${rgb.g};${rgb.b}m`;
}

/**
 * Lays a row on the page: every "back to default" inside it returns to the page's own ink and paper
 * instead of the terminal's, so a light or tinted terminal theme cannot show through.
 */
export function paintOnPage(row: string, ink: string, paper: string): string {
  const fg = sgr(38, ink);
  const bg = sgr(48, paper);
  return `${fg}${bg}${row.replaceAll("\x1b[39m", fg).replaceAll("\x1b[49m", bg)}\x1b[39m\x1b[49m`;
}

/** Skips `cells` cells of plain text, padding when a wide character straddles the cut. */
export function dropCells(text: string, cells: number): string {
  let used = 0;
  let index = 0;
  for (const ch of text) {
    if (used >= cells) break;
    used += charWidth(ch.codePointAt(0) ?? 0);
    index += ch.length;
  }
  return " ".repeat(Math.max(0, used - cells)) + text.slice(index);
}

/** Cuts plain text into rows of at most `width` cells, keeping every character and all spacing. */
export function cutToRows(text: string, width: number): string[] {
  const limit = Math.max(2, Math.floor(width));
  const rows: string[] = [];
  let rest = text;
  while (visibleWidth(rest) > limit) {
    const head = clipToWidth(rest, limit);
    rows.push(head);
    rest = rest.slice(head.length);
  }
  return [...rows, rest];
}

/** Pads or clips a frame to exactly `height` rows so the painter never leaves stale lines. */
export function fitHeight(frame: Frame, height: number): Frame {
  const target = Math.max(0, Math.floor(height));
  if (frame.rows.length === target) return frame;
  const rows = frame.rows.slice(0, target);
  while (rows.length < target) rows.push(fitRow("", frame.width));
  return { rows, width: frame.width };
}

/** A full repaint: clear, then write every row at its own position. */
export function renderFrame(frame: Frame, options: { clear?: boolean } = {}): string {
  const clear = options.clear ?? false;
  const parts: string[] = clear ? [SCREEN_CLEAR] : [];
  frame.rows.forEach((row, index) => {
    parts.push(moveCursor(index + 1, 1), row);
  });
  return parts.join("");
}

/**
 * The smallest write that turns `previous` into `next`: unchanged rows are skipped, changed rows
 * have only their changed cells written, and rows the new frame no longer has are cleared. A different width
 * forces a full repaint because every row moved.
 */
export function diffFrames(previous: Frame | null, next: Frame): string {
  if (previous === null || previous.width !== next.width) return renderFrame(next, { clear: true });

  const parts: string[] = [];
  const rowCount = Math.max(previous.rows.length, next.rows.length);
  for (let index = 0; index < rowCount; index++) {
    const before = previous.rows[index];
    const after = next.rows[index];
    if (before === after) continue;
    const changed =
      before === undefined || after === undefined ? null : diffRow(before, after, index + 1);
    parts.push(changed ?? moveCursor(index + 1, 1) + (after ?? LINE_ERASE));
  }
  return parts.join("");
}

/** Rows of a frame without escapes, for assertions and snapshot tests. */
export function plainRows(frame: Frame): string[] {
  return frame.rows.map((row) => stripAnsi(row));
}

/** The cells of one row as a plain string, padded, so a test can assert a rectangle. */
export function plainRow(row: string, width: number): string {
  return padEndVisible(stripAnsi(row).slice(0, width), width);
}

/** Counts the cells a row occupies; exposed so views and tests share one answer. */
export function rowWidth(row: string): number {
  return visibleWidth(row);
}

/** Cuts text at a cell boundary without adding an ellipsis. */
export function clipToWidth(text: string, width: number): string {
  if (width <= 0) return "";
  let out = "";
  let used = 0;
  for (const ch of text) {
    const w = charWidth(ch.codePointAt(0) ?? 0);
    if (used + w > width) break;
    out += ch;
    used += w;
  }
  return out;
}
