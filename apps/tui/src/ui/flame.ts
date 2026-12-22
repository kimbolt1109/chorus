import { mixHex, paintCells, sampleStops } from "./gradient.js";
import type { Palette, Theme } from "./theme.js";

/**
 * Uriel's mark drawn from the paths of `apps/web/public/uriel.svg`. A terminal cell is about twice as
 * tall as it is wide, so an upper half block with its own foreground and background is two square
 * pixels; edges blend into the page, which is what keeps the curve smooth at this size.
 */
type Point = readonly [number, number];
type Curve = readonly [Point, Point, Point];

const FLAME_START: Point = [50, 13];
const FLAME: readonly Curve[] = [
  [
    [58, 27],
    [74, 40],
    [74, 60],
  ],
  [
    [74, 75],
    [63, 86],
    [50, 86],
  ],
  [
    [37, 86],
    [26, 75],
    [26, 60],
  ],
  [
    [26, 49],
    [32, 41],
    [38, 35],
  ],
  [
    [38, 44],
    [42, 50],
    [47, 52],
  ],
  [
    [45, 38],
    [46, 25],
    [50, 13],
  ],
];
const CORE_START: Point = [50, 50];
const CORE: readonly Curve[] = [
  [
    [56, 58],
    [62, 63],
    [62, 70],
  ],
  [
    [62, 77],
    [57, 82],
    [50, 82],
  ],
  [
    [43, 82],
    [38, 77],
    [38, 70],
  ],
  [
    [38, 64],
    [43, 58],
    [50, 50],
  ],
];
const TOP = 13;
const BOTTOM = 86;
const MASK = 200;

function flatten(start: Point, curves: readonly Curve[]): Point[] {
  const points: Point[] = [start];
  let from = start;
  for (const [a, b, to] of curves) {
    for (let step = 1; step <= 14; step++) {
      const t = step / 14;
      const u = 1 - t;
      const at = (axis: 0 | 1): number =>
        u ** 3 * from[axis] + 3 * u * u * t * a[axis] + 3 * u * t * t * b[axis] + t ** 3 * to[axis];
      points.push([at(0), at(1)]);
    }
    from = to;
  }
  return points;
}

function contains(points: readonly Point[], x: number, y: number): boolean {
  let inside = false;
  let previous = points[points.length - 1] ?? [0, 0];
  for (const point of points) {
    if (
      point[1] > y !== previous[1] > y &&
      x < ((previous[0] - point[0]) * (y - point[1])) / (previous[1] - point[1]) + point[0]
    ) {
      inside = !inside;
    }
    previous = point;
  }
  return inside;
}

function rasterize(start: Point, curves: readonly Curve[]): Uint8Array {
  const points = flatten(start, curves);
  const mask = new Uint8Array(MASK * MASK);
  for (let y = 0; y < MASK; y++) {
    for (let x = 0; x < MASK; x++) {
      if (contains(points, ((x + 0.5) / MASK) * 100, ((y + 0.5) / MASK) * 100)) {
        mask[y * MASK + x] = 1;
      }
    }
  }
  return mask;
}

let masks: { readonly flame: Uint8Array; readonly core: Uint8Array } | null = null;

function shapeMasks(): { readonly flame: Uint8Array; readonly core: Uint8Array } {
  masks ??= { flame: rasterize(FLAME_START, FLAME), core: rasterize(CORE_START, CORE) };
  return masks;
}

function lookup(mask: Uint8Array, x: number, y: number): number {
  const column = Math.floor((x / 100) * MASK);
  const row = Math.floor((y / 100) * MASK);
  if (column < 0 || row < 0 || column >= MASK || row >= MASK) return 0;
  return mask[row * MASK + column] ?? 0;
}

/** The orange a half-covered edge pixel leans towards. */
const EDGE = "#c8641e";
const SUBSAMPLES = [1 / 8, 3 / 8, 5 / 8, 7 / 8];

export interface FlameOptions {
  readonly theme: Theme;
  /** Cells the drawing fills; the flame is centred and the glow uses the rest. */
  readonly width: number;
  readonly rows: number;
  /** Seconds of flicker. The same time always draws the same flame. */
  readonly time: number;
  /** The surface the flame sits on; the page unless it is drawn inside a panel. */
  readonly backdrop?: string;
}

/** How far the flame leans at a height: nothing at the base, most at the tip. */
function sway(height: number, time: number): number {
  return (
    height ** 1.6 *
    (Math.sin(time * 2.1 + height * 3.2) * 3.4 + Math.sin(time * 4.7 + height * 6) * 1.3)
  );
}

interface Sample {
  readonly color: string;
  /** Brightness from 0 to 1, for terminals without colour. */
  readonly light: number;
}

function samplePixel(
  px: number,
  py: number,
  options: { width: number; height: number; time: number; palette: Palette; backdrop: string },
): Sample {
  const { width, height, time, palette } = options;
  const unit = (BOTTOM - TOP) / (height * 0.86);
  const { flame, core } = shapeMasks();
  const toY = (y: number): number => BOTTOM + 3 - (height - y) * unit + unit;
  let flameHits = 0;
  let coreHits = 0;
  const breathe = 1 + Math.sin(time * 1.7) * 0.02;
  for (const dy of SUBSAMPLES) {
    const y = BOTTOM - (BOTTOM - toY(py + dy)) / breathe;
    const rise = Math.max(0, Math.min(1, (BOTTOM - y) / (BOTTOM - TOP)));
    const lean = sway(rise, time);
    for (const dx of SUBSAMPLES) {
      const x = 50 + (px + dx - width / 2) * unit - lean;
      flameHits += lookup(flame, x, y);
      coreHits += lookup(core, x + lean * 0.5, y);
    }
  }
  const total = SUBSAMPLES.length ** 2;
  const y = toY(py + 0.5);
  const x = 50 + (px + 0.5 - width / 2) * unit;
  const distance = Math.hypot((x - 50) / 62, (y - 70) / 52);
  // The light has to reach zero before the drawing ends, or its edge shows as a line.
  const fade = Math.min(1, (height - py - 0.5) / 5, (py + 0.5) / 3);
  const glow = Math.max(0, 1 - distance) ** 2 * (0.42 + Math.sin(time * 1.3) * 0.03) * fade;
  let color = mixHex(options.backdrop, palette.glow, glow);
  const rise = (BOTTOM - y) / (BOTTOM - TOP);
  const flameShare = flameHits / total;
  if (flameShare > 0) {
    // Half-covered pixels take a deeper orange; blending gold straight into navy turns grey.
    const body = sampleStops([palette.flameLow, palette.flameHigh], rise);
    color = mixHex(color, mixHex(EDGE, body, flameShare), flameShare);
  }
  const coreShare = coreHits / total;
  if (coreShare > 0) {
    color = mixHex(color, sampleStops([palette.core, "#ffffff"], rise * 2), coreShare);
  }
  return { color, light: Math.max(flameShare * (0.55 + rise * 0.3), coreShare) };
}

interface Ember {
  readonly x: number;
  readonly y: number;
  readonly strength: number;
}

/** Sparks that leave the tip, drift and cool. Each one repeats its own path. */
function embers(width: number, height: number, time: number): Ember[] {
  const sparks: Ember[] = [];
  for (let index = 0; index < 6; index++) {
    const life = (((time * (0.16 + index * 0.017) + index * 0.37) % 1) + 1) % 1;
    const side = index % 2 === 0 ? 1 : -1;
    const x =
      width / 2 + side * (1.5 + index * 0.9 + life * 3.4) + Math.sin(time * 1.4 + index * 2) * 1.1;
    sparks.push({
      x: Math.floor(x),
      y: Math.floor(height * (0.52 - life * 0.52)),
      strength: Math.sin(life * Math.PI) * 0.85,
    });
  }
  return sparks;
}

const LIGHT_RAMP = " .:-=+*#%@";

/** The flame as styled rows of `width` cells. Without colour it falls back to a brightness ramp. */
export function renderFlame(options: FlameOptions): string[] {
  const { theme, time } = options;
  const { styler, palette } = theme;
  const width = Math.max(1, Math.floor(options.width));
  const rowCount = Math.max(1, Math.floor(options.rows));
  const height = rowCount * 2;
  const context = { width, height, time, palette, backdrop: options.backdrop ?? palette.page };
  const sparks = embers(width, height, time);

  const pixel = (x: number, y: number): Sample => {
    const sample = samplePixel(x, y, context);
    if (sample.light > 0) return sample;
    const spark = sparks.find((candidate) => candidate.x === x && candidate.y === y);
    if (spark === undefined) return sample;
    return { color: mixHex(sample.color, palette.flameLow, spark.strength), light: 0 };
  };

  const rows: string[] = [];
  for (let row = 0; row < rowCount; row++) {
    let line = "";
    for (let x = 0; x < width; x++) {
      const upper = pixel(x, row * 2);
      const lower = pixel(x, row * 2 + 1);
      if (styler.noColor || !theme.unicode) {
        const light = (upper.light + lower.light) / 2;
        const glyph = LIGHT_RAMP[Math.round(light * (LIGHT_RAMP.length - 1))] ?? " ";
        line += styler.fgHex(upper.color, glyph);
      } else {
        line += styler.bgHex(lower.color, styler.fgHex(upper.color, "▀"));
      }
    }
    rows.push(line);
  }
  return rows;
}

/** The wordmark on a six-pixel grid, two pixels per cell row, drawn for this app. */
const LETTERS: Readonly<Record<string, readonly string[]>> = {
  U: ["##...##", "##...##", "##...##", "##...##", "##...##", ".#####."],
  R: ["######.", "##...##", "##...##", "######.", "##..##.", "##...##"],
  I: ["##", "##", "##", "##", "##", "##"],
  E: ["#######", "##.....", "#####..", "##.....", "##.....", "#######"],
  L: ["##.....", "##.....", "##.....", "##.....", "##.....", "#######"],
};
const LETTER_GAP = "...";

function wordPixels(word: string): string[] {
  return Array.from({ length: 6 }, (_, row) =>
    [...word].map((letter) => LETTERS[letter]?.[row] ?? "").join(LETTER_GAP),
  );
}

/** Cells the wordmark takes. */
export const WORDMARK_WIDTH = wordPixels("URIEL")[0]?.length ?? 0;

/** "URIEL" in three rows of half blocks, lit from the flame above it. */
export function renderWordmark(theme: Theme, time = 0): string[] {
  const pixels = wordPixels("URIEL");
  const { styler, palette } = theme;
  const rows: string[] = [];
  for (let row = 0; row < 3; row++) {
    const upper = pixels[row * 2] ?? "";
    const lower = pixels[row * 2 + 1] ?? "";
    let text = "";
    for (let x = 0; x < upper.length; x++) {
      const top = upper[x] === "#";
      const bottom = lower[x] === "#";
      text += top && bottom ? "█" : top ? "▀" : bottom ? "▄" : " ";
    }
    const center = upper.length / 2 + Math.sin(time * 0.9) * 5;
    rows.push(
      paintCells(styler, text, (x) => {
        const near = Math.max(0, 1 - Math.abs(x - center) / (upper.length * 0.55));
        const base = mixHex(palette.accent, "#ffffff", 0.15 + near * 0.6);
        return mixHex(base, palette.glow, row * 0.16);
      }),
    );
  }
  return rows;
}
