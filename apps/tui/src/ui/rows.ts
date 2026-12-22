import { padEndVisible, truncateText, visibleWidth, type AnsiStyler } from "./ansi.js";
import { paintCells, mixHex } from "./gradient.js";

const BACKGROUND_RESET = "\u001b[49m";

/** Text on the left and text on the right of one row; the left side gives way first. */
export function splitRow(left: string, right: string, width: number): string {
  if (right === "") return truncateText(left, width);
  const rightWidth = Math.min(visibleWidth(right), Math.max(0, width - 1));
  const leftWidth = Math.max(0, width - rightWidth - 1);
  return (
    padEndVisible(truncateText(left, leftWidth), width - rightWidth) +
    truncateText(right, rightWidth)
  );
}

/** A row filled to `width` on one background. Without colour there is nothing to fill. */
export function band(styler: AnsiStyler, color: string, text: string, width: number): string {
  if (styler.noColor) return truncateText(text, width);
  // A nested background ends with a reset; send it back to this band rather than to the page.
  const [open = ""] = styler.bgHex(color, "|").split("|");
  return styler.bgHex(
    color,
    padEndVisible(truncateText(text, width), width).replaceAll(BACKGROUND_RESET, open),
  );
}

/** A rule that starts in one colour and dissolves into the page. */
export function fadingRule(
  styler: AnsiStyler,
  glyph: string,
  width: number,
  from: string,
  into: string,
): string {
  const cells = Math.max(0, Math.floor(width));
  return paintCells(styler, glyph.repeat(cells), (index) =>
    mixHex(from, into, index / Math.max(1, cells)),
  );
}

/** `key label` pairs for the quiet line under a prompt or dialog. */
export function keyHints(
  styler: AnsiStyler,
  keyColor: string,
  hints: readonly { readonly key: string; readonly label: string }[],
): string {
  return hints
    .map((hint) => `${styler.fgHex(keyColor, hint.key)} ${styler.dim(hint.label)}`)
    .join("   ");
}
