import { padEndVisible, truncateText, visibleWidth } from "@/ui/ansi.js";
import type { AnsiStyler } from "@/ui/ansi.js";
import { gradientMeter } from "@/ui/gradient.js";
import { band, fadingRule, splitRow } from "@/ui/rows.js";
import type { Glyphs, Palette } from "@/ui/theme.js";

export type Tone = "ok" | "warn" | "danger" | "muted" | "accent";

export interface PanelRow {
  readonly id: string;
  readonly label: string;
  readonly meta: string;
  readonly tone?: Tone;
  /** A short right-aligned badge, such as `running` or `3/5`. */
  readonly badge?: string;
}

export interface PanelSection {
  readonly title: string;
  readonly rows: readonly PanelRow[];
}

export interface PanelOptions {
  readonly title: string;
  readonly help: string;
  readonly sections: readonly PanelSection[];
  readonly selectedIndex: number;
  readonly detail: readonly string[];
  readonly width: number;
  readonly height: number;
  readonly styler: AnsiStyler;
  readonly palette: Palette;
  readonly glyphs: Glyphs;
  readonly loading?: boolean;
  readonly error?: string | null;
}

function toneColour(tone: Tone | undefined, palette: Palette): string {
  switch (tone) {
    case "ok":
      return palette.ok;
    case "warn":
      return palette.warn;
    case "danger":
      return palette.danger;
    case "accent":
      return palette.accent;
    default:
      return palette.muted;
  }
}

/** The flat rows of a panel, in draw order, with their index counted over rows only. */
export function panelRows(sections: readonly PanelSection[]): PanelRow[] {
  return sections.flatMap((section) => section.rows);
}

/** Help text arrives as `key label · key label`; the keys are lifted out of it. */
function styledHelp(help: string, options: PanelOptions): string {
  const { styler, palette } = options;
  return help
    .split(" · ")
    .map((part) => {
      const space = part.indexOf(" ");
      if (space < 0) return styler.dim(part);
      return `${styler.fgHex(palette.accent, part.slice(0, space))} ${styler.dim(part.slice(space + 1))}`;
    })
    .join(styler.fgHex(palette.border, " · "));
}

/** Gives plain detail text its look: headings in the accent, `█░` bars as the app's own meter. */
function styledDetail(line: string, options: PanelOptions): string {
  const { styler, palette } = options;
  if (styler.noColor) return line;
  if (/^\S.{0,40}:$/.test(line)) {
    return styler.bold(styler.fgHex(palette.accent, line.slice(0, -1)));
  }
  return line.replace(/█+░*|░{4,}/g, (bar) =>
    gradientMeter(
      styler,
      bar.replaceAll("░", "").length / bar.length,
      bar.length,
      [palette.accent, palette.flameLow],
      palette.border,
    ),
  );
}

function listRows(
  options: PanelOptions,
  selected: number,
  width: number,
): { text: string; rowIndex: number | null }[] {
  const { styler, palette } = options;
  const lines: { text: string; rowIndex: number | null }[] = [];
  let rowIndex = 0;
  for (const section of options.sections) {
    if (section.rows.length === 0) continue;
    if (lines.length > 0) lines.push({ text: "", rowIndex: null });
    lines.push({
      text: ` ${styler.bold(styler.fgHex(palette.accent, section.title))}`,
      rowIndex: null,
    });
    for (const row of section.rows) {
      const isSelected = rowIndex === selected;
      const tone = toneColour(row.tone, palette);
      const cursor = isSelected
        ? styler.fgHex(palette.accent, options.glyphs.selected)
        : styler.fgHex(tone, "•");
      const label = isSelected ? styler.bold(row.label) : row.label;
      const meta = row.meta === "" ? "" : `  ${styler.dim(truncateText(row.meta, 24))}`;
      const badge = row.badge === undefined ? "" : `${styler.fgHex(tone, row.badge)} `;
      const text = splitRow(` ${cursor} ${label}${meta}`, badge, width);
      lines.push({
        text: isSelected ? band(styler, palette.selectedBand, text, width) : text,
        rowIndex,
      });
      rowIndex += 1;
    }
  }
  if (lines.length === 0) {
    lines.push({
      text: ` ${styler.dim(options.loading === true ? "Loading…" : "Nothing here yet.")}`,
      rowIndex: null,
    });
  }
  return lines;
}

const MIN_HEIGHT = 6;
/** The title and the rule below it. */
const HEADER_ROWS = 2;

/** Below this the list and the detail do not fit side by side. */
function isStacked(width: number): boolean {
  return width < 96;
}

function listWidthFor(width: number): number {
  return isStacked(width) ? width : Math.max(34, Math.min(54, Math.floor(width * 0.46)));
}

/** The cells one detail line may use in a panel of `width`. */
export function detailWidth(width: number): number {
  const panel = Math.max(20, width);
  return isStacked(panel) ? panel - 2 : panel - listWidthFor(panel) - 3;
}

/** The rows `listRows` draws for these sections. */
function listLineCount(sections: readonly PanelSection[]): number {
  const drawn = sections.filter((section) => section.rows.length > 0);
  return Math.max(1, panelRows(drawn).length + 2 * drawn.length - 1);
}

/** Stacked, the list gets the rows it needs but under half of the body: the detail has the rest. */
function listHeightFor(sections: readonly PanelSection[], width: number, body: number): number {
  if (!isStacked(width)) return body;
  return Math.max(3, Math.min(listLineCount(sections), Math.floor(body * 0.45)));
}

/** The detail lines that can be seen: the detail does not scroll. */
export function detailHeight(
  sections: readonly PanelSection[],
  width: number,
  height: number,
): number {
  const panel = Math.max(20, width);
  const body = Math.max(MIN_HEIGHT, height) - HEADER_ROWS;
  return isStacked(panel) ? body - listHeightFor(sections, panel, body) - 1 : body;
}

/**
 * Draws a section: title and keys, a rule, then the list with the selected row's detail beside it. A
 * narrow terminal stacks them instead. Returns exactly `height` rows of `width` cells.
 */
export function renderPanel(options: PanelOptions): string[] {
  const { styler, palette, glyphs } = options;
  const width = Math.max(20, options.width);
  const height = Math.max(MIN_HEIGHT, options.height);
  const count = panelRows(options.sections).length;
  const selected = Math.max(0, Math.min(options.selectedIndex, Math.max(0, count - 1)));

  const mark = styler.fgHex(palette.flameLow, "◆");
  const lines = [
    `${mark} ${styler.bold(options.title)}   ${styledHelp(options.help, options)}`,
    fadingRule(styler, glyphs.rule, width, palette.accent, palette.page),
  ];
  const bodyHeight = height - HEADER_ROWS;
  const stacked = isStacked(width);
  const listWidth = listWidthFor(width);
  const listHeight = listHeightFor(options.sections, width, bodyHeight);

  const list = listRows(options, selected, listWidth);
  const selectedLine = list.findIndex((line) => line.rowIndex === selected);
  const offset = Math.max(
    0,
    Math.min(list.length - listHeight, selectedLine - Math.floor(listHeight / 2)),
  );
  const shown = list.slice(offset, offset + listHeight).map((line) => line.text);
  const detail = options.detail.map((line) => styledDetail(line, options));

  if (stacked) {
    for (let index = 0; index < listHeight; index++) lines.push(shown[index] ?? "");
    lines.push(styler.fgHex(palette.border, glyphs.rule.repeat(width)));
    lines.push(...detail.map((line) => ` ${line}`));
  } else {
    const divider = styler.fgHex(palette.border, "│");
    for (let index = 0; index < bodyHeight; index++) {
      lines.push(
        `${padEndVisible(shown[index] ?? "", listWidth)}${divider} ${detail[index] ?? ""}`,
      );
    }
  }

  const rows = Array.from({ length: height }, (_, index) => lines[index] ?? "");
  if (options.error !== null && options.error !== undefined) {
    rows[height - 1] = styler.fgHex(palette.danger, `✗ ${options.error}`);
  }
  return rows.map((line) => padEndVisible(truncateText(line, width), width));
}

/** Wraps a detail paragraph to the column and keeps the line count bounded. */
export function detailLines(blocks: readonly string[], width: number): string[] {
  const out: string[] = [];
  for (const block of blocks) {
    const limit = Math.max(8, width);
    const words = block.split(/\s+/);
    let line = "";
    for (const word of words) {
      if (line === "") line = word;
      else if (visibleWidth(line) + 1 + visibleWidth(word) <= limit) line += " " + word;
      else {
        out.push(line);
        line = word;
      }
    }
    out.push(line);
  }
  return out;
}

/** A dim heading inside the detail column. */
export function detailHeading(text: string, styler: AnsiStyler): string {
  return styler.bold(text);
}
