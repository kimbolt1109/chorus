const CSI = "\x1b[";
// eslint-disable-next-line no-control-regex
const ANSI_PATTERN = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;

export interface RgbColor {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

export interface BoxOptions {
  readonly title?: string;
  readonly width?: number;
  readonly noColor?: boolean;
  readonly borderHex?: string;
}

export interface AnsiStyler {
  readonly noColor: boolean;
  bold(text: string): string;
  dim(text: string): string;
  italic(text: string): string;
  underline(text: string): string;
  inverse(text: string): string;
  fgHex(hex: string, text: string): string;
  bgHex(hex: string, text: string): string;
  fg256(code: number, text: string): string;
  bg256(code: number, text: string): string;
}

export const SCREEN_CLEAR = `${CSI}2J${CSI}H`;
export const ALT_SCREEN_ENTER = `${CSI}?1049h`;
export const ALT_SCREEN_EXIT = `${CSI}?1049l`;
/** Bracketed paste mode: terminals wrap pasted text in ESC[200~ … ESC[201~ so it is not typed. */
export const BRACKETED_PASTE_ON = `${CSI}?2004h`;
export const BRACKETED_PASTE_OFF = `${CSI}?2004l`;
export const CURSOR_HIDE = `${CSI}?25l`;
export const CURSOR_SHOW = `${CSI}?25h`;
/** Button and wheel reports in the SGR form, which has no column limit. */
export const MOUSE_ON = `${CSI}?1000h${CSI}?1006h`;
export const MOUSE_OFF = `${CSI}?1006l${CSI}?1000l`;
/** Synchronized output: the terminal shows the whole update at once instead of tearing. */
export const SYNC_BEGIN = `${CSI}?2026h`;
export const SYNC_END = `${CSI}?2026l`;
export const LINE_ERASE = `${CSI}2K`;

/** Moves cursor to 1-based terminal coordinates. */
export function moveCursor(row: number, col: number): string {
  const safeRow = Math.max(1, Math.floor(row));
  const safeCol = Math.max(1, Math.floor(col));
  return `${CSI}${safeRow};${safeCol}H`;
}

export function clearScreen(): string {
  return SCREEN_CLEAR;
}

export function enterAltScreen(): string {
  return `${ALT_SCREEN_ENTER}${BRACKETED_PASTE_ON}${CURSOR_HIDE}${SCREEN_CLEAR}`;
}

export function leaveAltScreen(): string {
  return `${MOUSE_OFF}${BRACKETED_PASTE_OFF}${CURSOR_SHOW}${ALT_SCREEN_EXIT}`;
}

function clampByte(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(255, Math.round(value)));
}

/** Parses `#RRGGBB` or `#RGB` hex strings into RGB channels. */
export function hexToRgb(hex: string): RgbColor | null {
  const cleaned = hex.trim().replace(/^#/, "");
  if (/^[0-9a-fA-F]{3}$/.test(cleaned)) {
    const r = Number.parseInt(cleaned[0]! + cleaned[0]!, 16);
    const g = Number.parseInt(cleaned[1]! + cleaned[1]!, 16);
    const b = Number.parseInt(cleaned[2]! + cleaned[2]!, 16);
    return { r, g, b };
  }
  if (/^[0-9a-fA-F]{6}$/.test(cleaned)) {
    const r = Number.parseInt(cleaned.slice(0, 2), 16);
    const g = Number.parseInt(cleaned.slice(2, 4), 16);
    const b = Number.parseInt(cleaned.slice(4, 6), 16);
    return { r, g, b };
  }
  return null;
}

function wrapSgr(open: string, close: string, text: string, noColor: boolean): string {
  if (noColor || text.length === 0) return text;
  return `${CSI}${open}m${text}${CSI}${close}m`;
}

export function bold(text: string, noColor = false): string {
  return wrapSgr("1", "22", text, noColor);
}

export function dim(text: string, noColor = false): string {
  return wrapSgr("2", "22", text, noColor);
}

export function italic(text: string, noColor = false): string {
  return wrapSgr("3", "23", text, noColor);
}

export function underline(text: string, noColor = false): string {
  return wrapSgr("4", "24", text, noColor);
}

export function inverse(text: string, noColor = false): string {
  return wrapSgr("7", "27", text, noColor);
}

export function fgRgb(r: number, g: number, b: number, text: string, noColor = false): string {
  return wrapSgr(`38;2;${clampByte(r)};${clampByte(g)};${clampByte(b)}`, "39", text, noColor);
}

export function bgRgb(r: number, g: number, b: number, text: string, noColor = false): string {
  return wrapSgr(`48;2;${clampByte(r)};${clampByte(g)};${clampByte(b)}`, "49", text, noColor);
}

export function fgHex(hex: string, text: string, noColor = false): string {
  const rgb = hexToRgb(hex);
  return rgb === null ? text : fgRgb(rgb.r, rgb.g, rgb.b, text, noColor);
}

export function bgHex(hex: string, text: string, noColor = false): string {
  const rgb = hexToRgb(hex);
  return rgb === null ? text : bgRgb(rgb.r, rgb.g, rgb.b, text, noColor);
}

export function fg256(code: number, text: string, noColor = false): string {
  return wrapSgr(`38;5;${clampByte(code)}`, "39", text, noColor);
}

export function bg256(code: number, text: string, noColor = false): string {
  return wrapSgr(`48;5;${clampByte(code)}`, "49", text, noColor);
}

/** Creates a styler bound to a NO_COLOR flag from config. */
export function createAnsiStyler(noColor: boolean): AnsiStyler {
  return {
    noColor,
    bold: (text) => bold(text, noColor),
    dim: (text) => dim(text, noColor),
    italic: (text) => italic(text, noColor),
    underline: (text) => underline(text, noColor),
    inverse: (text) => inverse(text, noColor),
    fgHex: (hex, text) => fgHex(hex, text, noColor),
    bgHex: (hex, text) => bgHex(hex, text, noColor),
    fg256: (code, text) => fg256(code, text, noColor),
    bg256: (code, text) => bg256(code, text, noColor),
  };
}

/** Removes ANSI CSI escape sequences for width calculations and plain text assertions. */
export function stripAnsi(text: string): string {
  return text.replace(ANSI_PATTERN, "");
}

/** Basic-plane symbols that terminals draw two cells wide because they default to emoji. */
const WIDE_SYMBOLS: readonly (readonly [number, number])[] = [
  [0x231a, 0x231b],
  [0x23e9, 0x23ec],
  [0x23f0, 0x23f0],
  [0x23f3, 0x23f3],
  [0x25fd, 0x25fe],
  [0x2614, 0x2615],
  [0x2648, 0x2653],
  [0x267f, 0x267f],
  [0x2693, 0x2693],
  [0x26a1, 0x26a1],
  [0x26aa, 0x26ab],
  [0x26bd, 0x26be],
  [0x26c4, 0x26c5],
  [0x26ce, 0x26ce],
  [0x26d4, 0x26d4],
  [0x26ea, 0x26ea],
  [0x26f2, 0x26f3],
  [0x26f5, 0x26f5],
  [0x26fa, 0x26fa],
  [0x26fd, 0x26fd],
  [0x2705, 0x2705],
  [0x270a, 0x270b],
  [0x2728, 0x2728],
  [0x274c, 0x274c],
  [0x274e, 0x274e],
  [0x2753, 0x2755],
  [0x2757, 0x2757],
  [0x2795, 0x2797],
  [0x27b0, 0x27b0],
  [0x27bf, 0x27bf],
  [0x2b1b, 0x2b1c],
  [0x2b50, 0x2b50],
  [0x2b55, 0x2b55],
];

/** Terminal cells one code point occupies: 0 for combining marks, 2 for wide East Asian and emoji. */
export function charWidth(cp: number): number {
  if (cp < 0x300) return cp === 0 ? 0 : 1;
  if (
    cp <= 0x036f ||
    (cp >= 0x200b && cp <= 0x200d) ||
    cp === 0x2060 ||
    cp === 0xfeff ||
    (cp >= 0xfe00 && cp <= 0xfe0f)
  ) {
    return 0;
  }
  if (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2e80 && cp <= 0x9fff) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe10 && cp <= 0xfe19) ||
    (cp >= 0xfe30 && cp <= 0xfe6f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f300 && cp <= 0x1faff)
  ) {
    return 2;
  }
  if (cp < 0x231a || cp > 0x2b55) return 1;
  return WIDE_SYMBOLS.some(([from, to]) => cp >= from && cp <= to) ? 2 : 1;
}

/**
 * Makes text from an agent, a tool or a file safe to place in a frame: escape sequences and control
 * characters would move the cursor or recolour the screen, and a tab has no fixed width.
 */
export function cleanText(text: string): string {
  return (
    text
      // eslint-disable-next-line no-control-regex
      .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?/g, "")
      .replace(ANSI_PATTERN, "")
      .replace(/\r\n?/g, "\n")
      .replace(/\t/g, "  ")
      // eslint-disable-next-line no-control-regex
      .replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, "")
  );
}

/** Returns approximate terminal cell width ignoring ANSI escape sequences. */
export function visibleWidth(text: string): number {
  const plain = stripAnsi(text);
  let width = 0;
  for (const ch of plain) {
    const cp = ch.codePointAt(0);
    if (cp !== undefined) width += charWidth(cp);
  }
  return width;
}

/**
 * Truncates text to fit within `maxWidth` terminal cells. Escape sequences are kept, including the
 * ones after the cut, so a clipped row keeps its colours and still closes every style it opened.
 */
export function truncateText(text: string, maxWidth: number, ellipsis = "…"): string {
  const limit = Math.max(0, Math.floor(maxWidth));
  if (limit === 0) return "";
  if (visibleWidth(text) <= limit) return text;

  const ellipsisWidth = visibleWidth(ellipsis);
  const suffix = limit <= ellipsisWidth ? "" : ellipsis;
  const target = limit - visibleWidth(suffix);
  let out = "";
  let used = 0;
  let cut = false;
  let index = 0;
  for (const escape of [...text.matchAll(ANSI_PATTERN), null]) {
    const end = escape?.index ?? text.length;
    if (!cut) {
      for (const ch of text.slice(index, end)) {
        const cells = charWidth(ch.codePointAt(0) ?? 0);
        if (used + cells > target) {
          cut = true;
          out += suffix;
          break;
        }
        out += ch;
        used += cells;
      }
    }
    if (escape !== null) {
      out += escape[0];
      index = end + escape[0].length;
    }
  }
  return out;
}

export function padEndVisible(text: string, width: number, fill = " "): string {
  const current = visibleWidth(text);
  if (current >= width) return text;
  const padChar = fill.length > 0 ? fill[0]! : " ";
  return `${text}${padChar.repeat(width - current)}`;
}

/** Word-wraps text cleanly to `maxWidth` cells, preserving explicit newlines. */
export function wrapText(text: string, maxWidth: number): string[] {
  const limit = Math.max(1, Math.floor(maxWidth));
  const paragraphs = stripAnsi(text).split(/\r?\n/);
  const result: string[] = [];

  for (const paragraph of paragraphs) {
    if (paragraph.trim() === "") {
      result.push("");
      continue;
    }
    const words = paragraph.trim().split(/\s+/);
    let line = "";
    for (const word of words) {
      if (line === "") {
        if (visibleWidth(word) <= limit) {
          line = word;
        } else {
          result.push(...splitWord(word, limit));
        }
        continue;
      }
      const candidate = `${line} ${word}`;
      if (visibleWidth(candidate) <= limit) {
        line = candidate;
      } else {
        result.push(line);
        if (visibleWidth(word) <= limit) {
          line = word;
        } else {
          const chunks = splitWord(word, limit);
          const last = chunks.pop();
          result.push(...chunks);
          line = last ?? "";
        }
      }
    }
    if (line !== "") result.push(line);
  }
  return result.length > 0 ? result : [""];
}

function splitWord(word: string, limit: number): string[] {
  const chunks: string[] = [];
  let current = "";
  let width = 0;
  for (const ch of word) {
    const cw = charWidth(ch.codePointAt(0) ?? 0);
    if (current !== "" && width + cw > limit) {
      chunks.push(current);
      current = ch;
      width = cw;
    } else {
      current += ch;
      width += cw;
    }
  }
  if (current !== "") chunks.push(current);
  return chunks;
}

/** Draws a rounded Unicode box around lines with optional title and color. */
export function drawBox(lines: readonly string[], options: BoxOptions = {}): string {
  const noColor = options.noColor ?? false;
  const borderHex = options.borderHex ?? "#6093E8";
  const contentMax = lines.reduce((max, line) => Math.max(max, visibleWidth(line)), 0);
  const titleWidth = options.title !== undefined ? visibleWidth(options.title) + 2 : 0;
  const innerWidth = Math.max(
    10,
    options.width !== undefined ? options.width - 4 : Math.max(contentMax, titleWidth),
  );

  const paintBorder = (s: string): string => fgHex(borderHex, s, noColor);
  const titleChunk =
    options.title !== undefined ? ` ${truncateText(options.title, Math.max(1, innerWidth))} ` : "";
  const titlePad = Math.max(0, innerWidth + 2 - visibleWidth(titleChunk) - 1);
  const top = paintBorder(`╭─${titleChunk}${"─".repeat(titlePad)}╮`);
  const bottom = paintBorder(`╰${"─".repeat(innerWidth + 2)}╯`);

  const body = lines.map((raw) => {
    const fitted =
      visibleWidth(raw) > innerWidth
        ? truncateText(raw, innerWidth)
        : padEndVisible(raw, innerWidth);
    return `${paintBorder("│")} ${fitted} ${paintBorder("│")}`;
  });

  return [top, ...body, bottom].join("\n");
}

/** Renders a horizontal percentage utilization bar with threshold coloring. */
export function renderMeterBar(percent: number, width = 12, noColor = false): string {
  const clamped = Math.max(0, Math.min(100, Number.isFinite(percent) ? percent : 0));
  const cells = Math.max(4, Math.floor(width));
  const filled = Math.round((clamped / 100) * cells);
  const bar = `${"█".repeat(filled)}${"░".repeat(cells - filled)}`;
  const pct = `${Math.round(clamped)}%`;
  if (noColor) return `[${bar}] ${pct}`;
  const hex = clamped >= 85 ? "#EF4444" : clamped >= 60 ? "#F59E0B" : "#34D399";
  return `${fgHex(hex, bar, false)} ${pct}`;
}
