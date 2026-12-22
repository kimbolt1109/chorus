import { charWidth, visibleWidth } from "./ansi.js";

/** The draft and its edit history. Every function returns a new value; nothing mutates in place. */
export interface TextInput {
  readonly text: string;
  /** Caret offset in `text`, 0 through `text.length`. */
  readonly cursor: number;
  readonly history: readonly string[];
  /** Index into `history` while browsing, or null while editing the live draft. */
  readonly historyIndex: number | null;
  /** What was typed before history browsing started, so it can be restored. */
  readonly stash: string;
}

export interface WrapSegment {
  /** Offset in the source string where this visual line begins. */
  readonly start: number;
  /** Offset where it ends; a newline is never included. */
  readonly end: number;
}

export function createTextInput(text = "", history: readonly string[] = []): TextInput {
  return { text, cursor: text.length, history, historyIndex: null, stash: "" };
}

/** Text between two offsets, clamped so a stale cursor can never throw. */
function slice(text: string, from: number, to: number): string {
  return text.slice(Math.max(0, from), Math.min(text.length, to));
}

/**
 * Breaks text into visual lines of at most `width` cells, preferring the last space in the window.
 * Segments carry source offsets so a caret can be placed with the same arithmetic the renderer uses.
 */
export function wrapWithIndex(text: string, width: number): WrapSegment[] {
  const limit = Math.max(1, Math.floor(width));
  const segments: WrapSegment[] = [];
  let index = 0;

  if (text === "") return [{ start: 0, end: 0 }];

  while (index <= text.length) {
    const start = index;
    let column = 0;
    let cursor = index;
    let lastSpace = -1;

    while (cursor < text.length) {
      const ch = text[cursor]!;
      if (ch === "\n") break;
      const codePoint = text.codePointAt(cursor) ?? 0;
      const size = codePoint > 0xffff ? 2 : 1;
      const cells = charWidth(codePoint);
      if (column + cells > limit) break;
      if (ch === " ") lastSpace = cursor;
      column += cells;
      cursor += size;
    }

    if (cursor < text.length && text[cursor] === " " && column > 0) {
      // The window ended exactly on a word boundary: take the line, drop the space.
      segments.push({ start, end: cursor });
      index = cursor + 1;
      continue;
    }
    if (cursor < text.length && text[cursor] !== "\n" && lastSpace > start) {
      segments.push({ start, end: lastSpace });
      index = lastSpace + 1;
      continue;
    }
    if (cursor < text.length && text[cursor] === "\n") {
      segments.push({ start, end: cursor });
      index = cursor + 1;
      continue;
    }
    if (cursor === start) {
      // One character wider than the window: give it its own line so progress is guaranteed.
      const codePoint = text.codePointAt(start) ?? 0;
      cursor = start + (codePoint > 0xffff ? 2 : 1);
    }
    segments.push({ start, end: cursor });
    index = cursor;
    if (index >= text.length) break;
  }

  return segments;
}

/** The visual lines of a draft. */
export function wrapInput(input: TextInput, width: number): string[] {
  return wrapWithIndex(input.text, width).map((segment) =>
    slice(input.text, segment.start, segment.end),
  );
}

/** Where the caret sits, as a visual row and a cell column. */
export function cursorPosition(
  input: TextInput,
  width: number,
): { row: number; column: number; rowCount: number } {
  const segments = wrapWithIndex(input.text, width);
  let row = 0;
  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i]!;
    if (segment.start <= input.cursor) row = i;
    else break;
  }
  // A caret exactly at a line's end belongs to that line, unless the text continues on the next one.
  const segment = segments[row] ?? { start: 0, end: 0 };
  const within = slice(input.text, segment.start, Math.max(segment.start, input.cursor));
  return { row, column: visibleWidth(within), rowCount: segments.length };
}

function withText(input: TextInput, text: string, cursor: number): TextInput {
  return { ...input, text, cursor: Math.max(0, Math.min(text.length, cursor)), historyIndex: null };
}

/** Inserts typing or pasted text at the caret. A paste may carry newlines. */
export function insertText(input: TextInput, chunk: string): TextInput {
  if (chunk === "") return input;
  const clean = chunk.replace(/\r\n?/g, "\n");
  const before = input.text.slice(0, input.cursor);
  const after = input.text.slice(input.cursor);
  return withText(input, before + clean + after, input.cursor + clean.length);
}

/** Replaces the whole draft, keeping the caret at the end. */
export function setText(input: TextInput, text: string): TextInput {
  return withText(input, text, text.length);
}

/** The two code units of a surrogate pair count as one character, so an emoji deletes once. */
function previousStep(text: string, cursor: number): number {
  return cursor >= 2 && (text.codePointAt(cursor - 2) ?? 0) > 0xffff ? 2 : 1;
}

export function backspace(input: TextInput): TextInput {
  if (input.cursor === 0) return input;
  const step = previousStep(input.text, input.cursor);
  return withText(
    input,
    slice(input.text, 0, input.cursor - step) + input.text.slice(input.cursor),
    input.cursor - step,
  );
}

export function deleteForward(input: TextInput): TextInput {
  if (input.cursor >= input.text.length) return input;
  const codePoint = input.text.codePointAt(input.cursor) ?? 0;
  const step = codePoint > 0xffff ? 2 : 1;
  return withText(
    input,
    slice(input.text, 0, input.cursor) + input.text.slice(input.cursor + step),
    input.cursor,
  );
}

export function moveLeft(input: TextInput): TextInput {
  if (input.cursor === 0) return input;
  const previous = input.text.codePointAt(input.cursor - 2) ?? 0;
  const step = previous > 0xffff ? 2 : 1;
  return { ...input, cursor: Math.max(0, input.cursor - step) };
}

export function moveRight(input: TextInput): TextInput {
  if (input.cursor >= input.text.length) return input;
  const codePoint = input.text.codePointAt(input.cursor) ?? 0;
  return {
    ...input,
    cursor: Math.min(input.text.length, input.cursor + (codePoint > 0xffff ? 2 : 1)),
  };
}

function lineStart(text: string, cursor: number): number {
  const index = text.lastIndexOf("\n", Math.max(0, cursor - 1));
  return index < 0 ? 0 : index + 1;
}

function lineEnd(text: string, cursor: number): number {
  const index = text.indexOf("\n", cursor);
  return index < 0 ? text.length : index;
}

export function moveLineStart(input: TextInput): TextInput {
  return { ...input, cursor: lineStart(input.text, input.cursor) };
}

export function moveLineEnd(input: TextInput): TextInput {
  return { ...input, cursor: lineEnd(input.text, input.cursor) };
}

/** Stops before the previous word, the way a shell editor's Ctrl+Left does. */
export function moveWordLeft(input: TextInput): TextInput {
  let cursor = input.cursor;
  while (cursor > 0 && /\s/.test(input.text[cursor - 1] ?? "")) cursor -= 1;
  while (cursor > 0 && !/[\s.]/.test(input.text[cursor - 1] ?? "")) cursor -= 1;
  return { ...input, cursor };
}

/** Stops after the next word. */
export function moveWordRight(input: TextInput): TextInput {
  let cursor = input.cursor;
  const length = input.text.length;
  while (cursor < length && /\s/.test(input.text[cursor] ?? "")) cursor += 1;
  while (cursor < length && !/\s/.test(input.text[cursor] ?? "")) cursor += 1;
  return { ...input, cursor };
}

/** Deletes the word before the caret; Ctrl+W and Alt+Backspace. */
export function deleteWordBefore(input: TextInput): TextInput {
  const target = moveWordLeft(input).cursor;
  if (target === input.cursor) return input;
  return withText(input, slice(input.text, 0, target) + input.text.slice(input.cursor), target);
}

/** Deletes from the line start to the caret. */
export function killToLineStart(input: TextInput): TextInput {
  const start = lineStart(input.text, input.cursor);
  if (start === input.cursor) return input;
  return withText(input, slice(input.text, 0, start) + input.text.slice(input.cursor), start);
}

/** Deletes from the caret to the line end. */
export function killToLineEnd(input: TextInput): TextInput {
  const end = lineEnd(input.text, input.cursor);
  if (end === input.cursor) return input;
  return withText(input, slice(input.text, 0, input.cursor) + input.text.slice(end), input.cursor);
}

export function insertNewline(input: TextInput): TextInput {
  return insertText(input, "\n");
}

/** True when the caret sits on the first visual row of the draft. */
export function isOnFirstLine(input: TextInput): boolean {
  return lineStart(input.text, input.cursor) === 0;
}

/** True when the caret sits on the last logical line, so Down can mean history instead of a row. */
export function isOnLastLine(input: TextInput): boolean {
  return lineEnd(input.text, input.cursor) === input.text.length;
}

function moveLogicalLine(input: TextInput, direction: -1 | 1): TextInput {
  const start = lineStart(input.text, input.cursor);
  const column = input.cursor - start;
  if (direction === -1) {
    if (start === 0) return input;
    const previousStart = lineStart(input.text, start - 1);
    const previousEnd = start - 1;
    return { ...input, cursor: Math.min(previousStart + column, previousEnd) };
  }
  const end = lineEnd(input.text, input.cursor);
  if (end >= input.text.length) return input;
  const nextStart = end + 1;
  const nextEnd = lineEnd(input.text, nextStart);
  return { ...input, cursor: Math.min(nextStart + column, nextEnd) };
}

/** Up: browses history on a single line, otherwise moves a logical line up. */
export function moveUp(input: TextInput): TextInput {
  if (!input.text.includes("\n") && input.history.length > 0) return historyPrevious(input);
  return moveLogicalLine(input, -1);
}

/** Down: browses history forward on a single line, otherwise moves a logical line down. */
export function moveDown(input: TextInput): TextInput {
  if (!input.text.includes("\n") && input.historyIndex !== null) return historyNext(input);
  return moveLogicalLine(input, 1);
}

export function historyPrevious(input: TextInput): TextInput {
  if (input.history.length === 0) return input;
  const nextIndex =
    input.historyIndex === null ? input.history.length - 1 : Math.max(0, input.historyIndex - 1);
  const stashed = input.historyIndex === null ? input.text : input.stash;
  const text = input.history[nextIndex] ?? "";
  return { ...input, text, cursor: text.length, historyIndex: nextIndex, stash: stashed };
}

export function historyNext(input: TextInput): TextInput {
  if (input.historyIndex === null) return input;
  const nextIndex = input.historyIndex + 1;
  if (nextIndex >= input.history.length) {
    return {
      ...input,
      text: input.stash,
      cursor: input.stash.length,
      historyIndex: null,
      stash: "",
    };
  }
  const text = input.history[nextIndex] ?? "";
  return { ...input, text, cursor: text.length, historyIndex: nextIndex };
}

/** True when the draft is blank, the only state in which Enter can mean "send". */
export function isBlank(input: TextInput): boolean {
  return input.text.trim() === "";
}

/** Clears the draft but keeps the history, the way the composer's Esc and /clear do. */
export function clearDraft(input: TextInput): TextInput {
  return { ...input, text: "", cursor: 0, historyIndex: null, stash: "" };
}

const HISTORY_LIMIT = 100;

/** Records a submitted message, dropping an immediate repeat, and returns the emptied draft. */
export function submitDraft(input: TextInput): { sent: string; input: TextInput } {
  const sent = input.text;
  const trimmed = sent.trim();
  const history =
    trimmed === "" || input.history[input.history.length - 1] === trimmed
      ? input.history
      : [...input.history, trimmed].slice(-HISTORY_LIMIT);
  return { sent, input: { ...input, text: "", cursor: 0, history, historyIndex: null, stash: "" } };
}
