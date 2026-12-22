import { charWidth, moveCursor } from "./ansi.js";

/** What one column of a row shows. The second column of a wide character has empty text. */
interface Cell {
  readonly text: string;
  readonly style: string;
}

const RESET = "\x1b[0m";
/** Unchanged cells between two changes that are cheaper to send again than to jump over. */
const MERGE_GAP = 3;

/** Each attribute's own slot, so a row's nested colours reduce to what is finally on screen. */
interface Style {
  fg: string;
  bg: string;
  marks: Set<string>;
}

const MARK_OFF: Readonly<Record<string, readonly string[]>> = {
  "22": ["1", "2"],
  "23": ["3"],
  "24": ["4"],
  "27": ["7"],
  "29": ["9"],
};

/** Applies one colour sequence. Returns false for a parameter this module does not know. */
function applyStyle(style: Style, params: string): boolean {
  const parts = params === "" ? ["0"] : params.split(";");
  for (let index = 0; index < parts.length; index++) {
    const part = parts[index] ?? "";
    if (part === "0" || part === "") {
      style.fg = "";
      style.bg = "";
      style.marks.clear();
    } else if (part === "38" || part === "48") {
      const length = parts[index + 1] === "2" ? 5 : 3;
      const color = parts.slice(index, index + length).join(";");
      if (part === "38") style.fg = color;
      else style.bg = color;
      index += length - 1;
    } else if (part === "39") style.fg = "";
    else if (part === "49") style.bg = "";
    else if (["1", "2", "3", "4", "7", "9"].includes(part)) style.marks.add(part);
    else if (MARK_OFF[part] !== undefined) {
      for (const mark of MARK_OFF[part]) style.marks.delete(mark);
    } else return false;
  }
  return true;
}

/** A row as cells, or null when it holds an escape that is not plain colour. */
function toCells(row: string): Cell[] | null {
  const cells: Cell[] = [];
  const style: Style = { fg: "", bg: "", marks: new Set() };
  let current = "";
  let index = 0;
  while (index < row.length) {
    if (row[index] === "\x1b") {
      const end = row.indexOf("m", index);
      const params = row.slice(index + 2, end);
      if (row[index + 1] !== "[" || end < 0 || !/^[\d;]*$/.test(params)) return null;
      if (!applyStyle(style, params)) return null;
      current = [...[...style.marks].sort(), style.fg, style.bg].filter(Boolean).join(";");
      index = end + 1;
      continue;
    }
    const code = row.codePointAt(index) ?? 0;
    const text = String.fromCodePoint(code);
    index += text.length;
    const width = charWidth(code);
    const last = cells.at(-1);
    if (width === 0) {
      if (last !== undefined) cells[cells.length - 1] = { ...last, text: last.text + text };
      continue;
    }
    cells.push({ text, style: current });
    if (width === 2) cells.push({ text: "", style: current });
  }
  return cells;
}

/**
 * The smallest write that turns one drawn row into another of the same width: only the runs of cells
 * that differ. Animated art changes a few cells per frame, and a terminal is slow to take in colour.
 * Returns null when a row cannot be compared cell by cell, so the caller sends it whole.
 */
export function diffRow(before: string, after: string, screenRow: number): string | null {
  const from = toCells(before);
  const to = toCells(after);
  if (from === null || to === null || from.length !== to.length) return null;
  const isSame = (column: number): boolean =>
    from[column]?.text === to[column]?.text && from[column]?.style === to[column]?.style;

  let out = "";
  let column = 0;
  while (column < to.length) {
    if (isSame(column)) {
      column += 1;
      continue;
    }
    let end = column + 1;
    for (let next = end; next < to.length && next - end <= MERGE_GAP; next++) {
      if (!isSame(next)) end = next + 1;
    }
    out += moveCursor(screenRow, column + 1);
    let style = "";
    for (const cell of to.slice(column, end)) {
      if (cell.style !== style) {
        out += cell.style === "" ? RESET : `\x1b[0;${cell.style}m`;
        style = cell.style;
      }
      out += cell.text;
    }
    if (style !== "") out += RESET;
    column = end;
  }
  return out;
}
