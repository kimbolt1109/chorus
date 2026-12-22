import { hexToRgb, type AnsiStyler } from "./ansi.js";

function channel(value: number): string {
  return Math.max(0, Math.min(255, Math.round(value)))
    .toString(16)
    .padStart(2, "0");
}

/** The colour `amount` of the way from one hex colour to another. */
export function mixHex(from: string, to: string, amount: number): string {
  const a = hexToRgb(from);
  const b = hexToRgb(to);
  if (a === null || b === null) return from;
  const t = Math.max(0, Math.min(1, amount));
  const blend = (x: number, y: number): string => channel(x + (y - x) * t);
  return `#${blend(a.r, b.r)}${blend(a.g, b.g)}${blend(a.b, b.b)}`;
}

/** The colour at `position` (0 to 1) along evenly spaced stops. */
export function sampleStops(stops: readonly string[], position: number): string {
  const last = stops.length - 1;
  if (last <= 0) return stops[0] ?? "#ffffff";
  const scaled = Math.max(0, Math.min(1, position)) * last;
  const index = Math.min(last - 1, Math.floor(scaled));
  return mixHex(stops[index] ?? "", stops[index + 1] ?? "", scaled - index);
}

/** Colours text cell by cell; neighbours that share a colour share one escape sequence. */
export function paintCells(
  styler: AnsiStyler,
  text: string,
  colorAt: (index: number) => string,
): string {
  if (styler.noColor) return text;
  let out = "";
  let run = "";
  let runColor = "";
  let index = 0;
  for (const ch of text) {
    const color = colorAt(index);
    index += 1;
    if (color !== runColor && run !== "") {
      out += styler.fgHex(runColor, run);
      run = "";
    }
    runColor = color;
    run += ch;
  }
  return run === "" ? out : out + styler.fgHex(runColor, run);
}

/** Text whose colour runs through the stops from its first character to its last. */
export function gradientText(styler: AnsiStyler, text: string, stops: readonly string[]): string {
  const span = Math.max(1, [...text].length - 1);
  return paintCells(styler, text, (index) => sampleStops(stops, index / span));
}

/** A soft light sweeping over a word, for work in progress. `phase` is a frame counter. */
export function shimmerText(
  styler: AnsiStyler,
  text: string,
  phase: number,
  base: string,
  light: string,
): string {
  const length = [...text].length;
  const travel = length + 10;
  const center = (((phase % travel) + travel) % travel) - 5;
  return paintCells(styler, text, (index) =>
    mixHex(base, light, Math.max(0, 1 - Math.abs(index - center) / 4)),
  );
}

/** A slim meter whose fill carries a gradient. Anything above zero shows at least one cell. */
export function gradientMeter(
  styler: AnsiStyler,
  ratio: number,
  width: number,
  stops: readonly string[],
  track: string,
): string {
  const cells = Math.max(1, Math.floor(width));
  const share = Math.max(0, Math.min(1, ratio));
  const full = share === 0 ? 0 : Math.max(1, Math.round(share * cells));
  if (styler.noColor) return "█".repeat(full) + "░".repeat(cells - full);
  return paintCells(styler, "━".repeat(cells), (index) =>
    index < full ? sampleStops(stops, index / Math.max(1, cells - 1)) : track,
  );
}
