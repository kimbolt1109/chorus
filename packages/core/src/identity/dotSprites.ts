import type { ProviderKind } from "../provider/models.js";
import type { ProviderProfile } from "../provider/profiles.js";

/**
 * Pure 7x7 dot-matrix character sprites for Uriel and every provider voice.
 * Replaces two-letter initial badges ("Cl", "Cx", "Ag", "Oc", ...) everywhere:
 * rendered as crisp SVG dot grids in web/desktop and Unicode Braille in the TUI.
 */

export const DOT_SPRITE_IDS = [
  "uriel",
  "claude",
  "codex",
  "agy",
  "opencode",
  "qwen",
  "hermes",
  "tui",
  "acp",
  "replay",
  "custom",
] as const;

export type DotSpriteId = (typeof DOT_SPRITE_IDS)[number];

export type DotSpriteState = "idle" | "thinking" | "speaking" | "needs_you" | "done" | "error";

export type DotKind = "body" | "eye" | "accent";

export interface DotPoint {
  readonly x: number;
  readonly y: number;
  readonly kind: DotKind;
}

export interface DotSpriteSpec {
  readonly id: DotSpriteId;
  readonly label: string;
  /** 135-degree background gradient [from, to] for circular voice badges. */
  readonly gradient: readonly [string, string];
  /** Primary body dot fill on the gradient disc. */
  readonly dotColor: string;
  /** Eye / highlight dot fill. */
  readonly eyeColor: string;
  /** 7 rows of 7 chars: '.' empty, '#' body dot, 'o' eye dot, '*' accent dot. */
  readonly grid: readonly [string, string, string, string, string, string, string];
}

export const DOT_SPRITE_GRID_SIZE = 7;

export const DOT_SPRITES: Readonly<Record<DotSpriteId, DotSpriteSpec>> = {
  uriel: {
    id: "uriel",
    label: "Uriel",
    gradient: ["#2358A6", "#6093E8"],
    dotColor: "#F8FAFF",
    eyeColor: "#FDE68A",
    grid: ["..###..", ".#...#.", "#.*o*.#", "##*#*##", ".#*#*#.", "..#*#..", "...#..."],
  },
  claude: {
    id: "claude",
    label: "Claude",
    gradient: ["#F08A63", "#F8C1A8"],
    dotColor: "#191919",
    eyeColor: "#FFF7F3",
    grid: [".#...#.", ".#####.", "##o#o##", "#######", ".#####.", ".#.#.#.", "......."],
  },
  codex: {
    id: "codex",
    label: "Codex",
    gradient: ["#7FB1F7", "#CFE3FE"],
    dotColor: "#141B2D",
    eyeColor: "#F8FAFF",
    grid: [".#...#.", "#######", "#o###o#", ".##*##.", ".#####.", "..###..", "..#.#.."],
  },
  agy: {
    id: "agy",
    label: "Antigravity",
    gradient: ["#9AAAF0", "#D3DBFB"],
    dotColor: "#141B2D",
    eyeColor: "#FFFFFF",
    grid: ["...*...", "..###..", ".#o#o#.", "*#####*", ".#...#.", ".#.#.#.", "......."],
  },
  opencode: {
    id: "opencode",
    label: "OpenCode",
    gradient: ["#6FCFB0", "#C9F0E2"],
    dotColor: "#102820",
    eyeColor: "#F5FFFC",
    grid: ["#.....#", "##...##", "#######", "#o###o#", ".#####.", "..#*#..", "...#..."],
  },
  qwen: {
    id: "qwen",
    label: "Qwen",
    gradient: ["#E3B866", "#F6E3B8"],
    dotColor: "#261B07",
    eyeColor: "#FFFDF5",
    grid: ["..#.#..", ".#####.", "##o#o##", "#######", ".#*#*#.", "..###..", "......."],
  },
  hermes: {
    id: "hermes",
    label: "Hermes",
    gradient: ["#5CB8C9", "#BBE8F0"],
    dotColor: "#10252B",
    eyeColor: "#F2FCFE",
    grid: ["..###..", "#.#.#.#", "#######", ".#o#o#.", "..###..", ".#...#.", "......."],
  },
  tui: {
    id: "tui",
    label: "TUI Agent",
    gradient: ["#8E9BB0", "#D4DCE8"],
    dotColor: "#141B2D",
    eyeColor: "#F8FAFF",
    grid: [".#####.", "#.....#", "#.o.o.#", "#..*..#", ".#####.", "..#.#..", "......."],
  },
  acp: {
    id: "acp",
    label: "ACP",
    gradient: ["#8B98D8", "#CFD5F5"],
    dotColor: "#141B2D",
    eyeColor: "#F8FAFF",
    grid: ["...#...", "..#*#..", ".#o#o#.", "##...##", ".#...#.", "..###..", "......."],
  },
  replay: {
    id: "replay",
    label: "Replay",
    gradient: ["#A8A2B8", "#DEDAE8"],
    dotColor: "#1C1826",
    eyeColor: "#FAF8FF",
    grid: ["..###..", ".#####.", "##o#o##", "#######", "#######", "#.#.#.#", "......."],
  },
  custom: {
    id: "custom",
    label: "Custom",
    gradient: ["#9AA8BF", "#D9E0EC"],
    dotColor: "#141B2D",
    eyeColor: "#F8FAFF",
    grid: ["..###..", ".#####.", "##o#o##", "#######", ".#***#.", "..###..", "......."],
  },
};

export function isDotSpriteId(value: string): value is DotSpriteId {
  return Object.hasOwn(DOT_SPRITES, value);
}

/** Resolves a dot-character sprite id from a provider kind and optional flavor/profile id. */
export function resolveDotSpriteId(
  kind: ProviderKind | string,
  flavor?: string | null,
  profileId?: string | null,
): DotSpriteId {
  if (kind === "acp") {
    if (flavor === "agy") return "agy";
    if (flavor === "opencode") return "opencode";
    const lowered = (profileId ?? "").toLowerCase();
    if (lowered.includes("agy") || lowered.includes("antigravity")) return "agy";
    if (lowered.includes("opencode")) return "opencode";
    if (lowered.includes("qwen")) return "qwen";
    if (lowered.includes("hermes")) return "hermes";
    return "acp";
  }
  if (isDotSpriteId(kind)) return kind;
  const lowered = (profileId ?? "").toLowerCase();
  if (lowered.includes("claude")) return "claude";
  if (lowered.includes("codex")) return "codex";
  if (lowered.includes("opencode")) return "opencode";
  if (lowered.includes("qwen")) return "qwen";
  if (lowered.includes("hermes")) return "hermes";
  return "custom";
}

/** Convenience resolver for a configured provider profile. */
export function dotSpriteForProfile(profile: Pick<ProviderProfile, "id" | "kind" | "flavor">): {
  sprite: DotSpriteId;
  spec: DotSpriteSpec;
} {
  const sprite = resolveDotSpriteId(profile.kind, profile.flavor, profile.id);
  return { sprite, spec: DOT_SPRITES[sprite] };
}

/**
 * Extracts dot coordinates for SVG rendering.
 * State adjusts accent/eye points cleanly without mutating the sprite spec.
 */
export function dotSpritePoints(id: DotSpriteId, state: DotSpriteState = "idle"): DotPoint[] {
  const spec = DOT_SPRITES[id];
  const points: DotPoint[] = [];

  for (let y = 0; y < DOT_SPRITE_GRID_SIZE; y++) {
    const row = spec.grid[y] ?? "";
    for (let x = 0; x < DOT_SPRITE_GRID_SIZE; x++) {
      const ch = row[x];
      if (ch === "#") {
        points.push({ x, y, kind: "body" });
      } else if (ch === "o") {
        // In thinking/error states, eyes shift to accent so UIs can highlight or blink them.
        points.push({
          x,
          y,
          kind: state === "error" || state === "needs_you" ? "accent" : "eye",
        });
      } else if (ch === "*") {
        points.push({ x, y, kind: "accent" });
      }
    }
  }

  // Add a top-right notification pip when waiting on the user, if that cell is free.
  if (state === "needs_you" && !points.some((p) => p.x === 6 && p.y === 0)) {
    points.push({ x: 6, y: 0, kind: "accent" });
  }
  return points;
}

// Unicode Braille cell bitmask for a 2x4 subgrid (dx in 0..1, dy in 0..3).
const BRAILLE_BITS: readonly (readonly [number, number])[] = [
  [0x01, 0x08],
  [0x02, 0x10],
  [0x04, 0x20],
  [0x40, 0x80],
];

/**
 * Renders a 7x7 dot-character sprite into 2 rows of 4 Unicode Braille characters
 * for crisp terminal display in apps/tui.
 */
export function renderDotSpriteBraille(
  id: DotSpriteId,
  state: DotSpriteState = "idle",
): readonly [string, string] {
  const lit = new Set(dotSpritePoints(id, state).map((p) => `${p.x},${p.y}`));
  const rows: string[] = [];
  for (let rowBand = 0; rowBand < 2; rowBand++) {
    let line = "";
    const baseY = rowBand * 4;
    for (let colBand = 0; colBand < 4; colBand++) {
      const baseX = colBand * 2;
      let mask = 0;
      for (let dy = 0; dy < 4; dy++) {
        const pair = BRAILLE_BITS[dy];
        if (pair === undefined) continue;
        for (let dx = 0; dx < 2; dx++) {
          const x = baseX + dx;
          const y = baseY + dy;
          if (x < DOT_SPRITE_GRID_SIZE && y < DOT_SPRITE_GRID_SIZE && lit.has(`${x},${y}`)) {
            mask |= pair[dx] ?? 0;
          }
        }
      }
      line += String.fromCharCode(0x2800 + mask);
    }
    rows.push(line);
  }
  return [rows[0] ?? "⠀⠀", rows[1] ?? "⠀⠀"];
}

/** Single-line compact Braille emblem (top half) for dense terminal lists and badges. */
export function renderDotSpriteInline(id: DotSpriteId, state: DotSpriteState = "idle"): string {
  const [top] = renderDotSpriteBraille(id, state);
  return top;
}
