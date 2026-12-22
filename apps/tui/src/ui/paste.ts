import { insertText, type TextInput } from "./textInput.js";

/** A long paste folded into a placeholder so the composer stays readable. */
export interface PasteEntry {
  /** 1-based paste number shown in the placeholder. */
  readonly id: number;
  readonly placeholder: string;
  /** The full pasted text, sent in place of the placeholder. */
  readonly text: string;
  readonly lines: number;
  readonly chars: number;
}

/** Pastes longer than this many lines, or this many characters, fold into a placeholder. */
export const PASTE_FOLD_LINES = 3;
export const PASTE_FOLD_CHARS = 800;

/** Normalises line endings from terminal pastes (CRLF and lone CR become LF). */
export function normalizePasted(text: string): string {
  return text.replace(/\r\n?/g, "\n");
}

export function lineCount(text: string): number {
  if (text === "") return 0;
  return text.split("\n").length;
}

/** True when a paste should collapse to a `[Pasted text #N …]` placeholder. */
export function shouldFoldPaste(text: string): boolean {
  const normalized = normalizePasted(text);
  return lineCount(normalized) > PASTE_FOLD_LINES || normalized.length > PASTE_FOLD_CHARS;
}

/** The label a folded paste shows in the draft: `[Pasted text #1 +120 lines]` or `… +1,234 chars]`. */
export function pastePlaceholder(id: number, text: string): string {
  const normalized = normalizePasted(text);
  const lines = lineCount(normalized);
  if (lines > 1) return `[Pasted text #${id} +${lines} lines]`;
  return `[Pasted text #${id} +${normalized.length.toLocaleString("en-US")} chars]`;
}

/** Builds the next paste entry, numbering after every entry already in the draft. */
export function foldPaste(
  text: string,
  existing: readonly PasteEntry[],
): { readonly placeholder: string; readonly entry: PasteEntry } {
  const normalized = normalizePasted(text);
  const id = existing.reduce((max, entry) => Math.max(max, entry.id), 0) + 1;
  const placeholder = pastePlaceholder(id, normalized);
  return {
    placeholder,
    entry: {
      id,
      placeholder,
      text: normalized,
      lines: lineCount(normalized),
      chars: normalized.length,
    },
  };
}

/** Replaces every placeholder still present in `text` with its pasted content. */
export function expandPastes(text: string, entries: readonly PasteEntry[]): string {
  let result = text;
  for (const entry of entries) {
    if (result.includes(entry.placeholder)) {
      result = result.split(entry.placeholder).join(entry.text);
    }
  }
  return result;
}

/** Inserts a paste at the caret, folding it into a placeholder when it is long enough. */
export function applyPaste(
  input: TextInput,
  raw: string,
  entries: readonly PasteEntry[],
): { readonly input: TextInput; readonly entries: readonly PasteEntry[] } {
  const text = normalizePasted(raw);
  if (!shouldFoldPaste(text)) {
    return { input: insertText(input, text), entries };
  }
  const { placeholder, entry } = foldPaste(text, entries);
  const after = input.text.slice(input.cursor);
  const separator = after.startsWith(" ") || after.startsWith("\n") ? "" : " ";
  return {
    input: insertText(input, placeholder + separator),
    entries: [...entries, entry],
  };
}

const IMAGE_EXTENSION = /\.(png|jpe?g|gif|webp|bmp)$/i;

/**
 * True when a pasted string is a single local image path (or `file://` URL) rather than prose.
 * Used to turn "copy image path, paste" into an attachment the way Codex and OpenCode do.
 */
export function looksLikeImagePath(text: string, exists?: (path: string) => boolean): boolean {
  const raw = text.trim();
  if (raw === "" || raw.includes("\n")) return false;
  if (/^https?:\/\//i.test(raw)) return false;
  const quoted = /^["'][^"']+["']$/.test(raw);
  const path = raw.replace(/^["']|["']$/g, "").replace(/^file:\/\//i, "");
  if (!IMAGE_EXTENSION.test(path)) return false;
  if (!/\s/.test(path) || quoted) return true;
  // An unquoted path containing spaces only counts when the file really exists, so prose is never attached.
  return exists !== undefined && exists(path);
}

/** `[Image #N]` placeholder for the Nth image attached to the draft. */
export function imagePlaceholder(index: number): string {
  return `[Image #${index}]`;
}
