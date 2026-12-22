import type { AnsiStyler } from "./ansi.js";
import { createAnsiStyler } from "./ansi.js";

/** The glyphs a view may use. `ascii` is the fallback when the terminal cannot be trusted. */
export interface Glyphs {
  readonly prompt: string;
  readonly userMark: string;
  readonly agentMark: string;
  readonly selected: string;
  readonly unselected: string;
  readonly check: string;
  readonly cross: string;
  readonly dot: string;
  readonly activeDot: string;
  readonly arrow: string;
  readonly bullet: string;
  readonly branch: string;
  readonly gear: string;
  readonly warn: string;
  readonly info: string;
  readonly spinner: readonly string[];
  readonly still: string;
  readonly rule: string;
  /** Left bar of a block: the user message frame and the approval prompt. */
  readonly bar: string;
  /** A star for a pinned or starred row. */
  readonly star: string;
}

const UNICODE_GLYPHS: Glyphs = {
  prompt: "❯",
  userMark: "▌",
  agentMark: "◆",
  selected: "›",
  unselected: " ",
  check: "✔",
  cross: "✖",
  dot: "○",
  activeDot: "●",
  arrow: "→",
  bullet: "•",
  branch: "⎇",
  gear: "⚙",
  warn: "⚠",
  info: "ℹ",
  spinner: ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"],
  still: "·",
  rule: "─",
  bar: "▌",
  star: "★",
};

const ASCII_GLYPHS: Glyphs = {
  prompt: ">",
  userMark: "|",
  agentMark: "*",
  selected: ">",
  unselected: " ",
  check: "x",
  cross: "x",
  dot: "-",
  activeDot: "*",
  arrow: "->",
  bullet: "-",
  branch: "+",
  gear: "*",
  warn: "!",
  info: "i",
  spinner: ["-", "\\", "|", "/"],
  still: ".",
  rule: "-",
  bar: "|",
  star: "*",
};

/** The colours views use. Hex is the source; the styler decides whether the terminal gets them. */
export interface Palette {
  readonly text: string;
  readonly muted: string;
  readonly dim: string;
  readonly border: string;
  readonly accent: string;
  readonly ok: string;
  readonly warn: string;
  readonly danger: string;
  readonly code: string;
  readonly plan: string;
  readonly full: string;
  readonly user: string;
  readonly agent: string;
  readonly diffAdd: string;
  readonly diffRemove: string;
  readonly diffHunk: string;
  /** The text colour on a focused selection band (accent background). */
  readonly onAccent: string;
  /** A raised surface, used behind the prompt box, dialogs and the selected row. */
  readonly raised: string;
  /** A slightly brighter raised surface for the focused prompt or dialog. */
  readonly raisedHigh: string;
  /** Background of the focused selection band. */
  readonly selectedBand: string;
  /** The page itself. The workbench paints it edge to edge so contrast never depends on the terminal. */
  readonly page: string;
  /** Row tints behind added and removed diff lines. */
  readonly diffAddBand: string;
  readonly diffRemoveBand: string;
  /** The flame of Uriel's mark, from its base to its tip. */
  readonly flameLow: string;
  readonly flameHigh: string;
  /** The pale core of the mark, and the blue light it throws. */
  readonly core: string;
  readonly glow: string;
}

/**
 * Uriel's night palette, the dark values of `apps/web/src/ui/tokens.css`, so the terminal and the web
 * app are one product. Blue means interaction, gold means "needs you", green and red are outcomes.
 */
export const DARK_PALETTE: Palette = {
  text: "#e9eefb",
  muted: "#8f9dba",
  dim: "#64718f",
  border: "#34405f",
  accent: "#9fbff2",
  ok: "#4adeac",
  warn: "#f5c26b",
  danger: "#ff8585",
  code: "#a9d7f5",
  plan: "#b7a6f5",
  full: "#f08a63",
  user: "#9fbff2",
  agent: "#f08a63",
  diffAdd: "#4fd6be",
  diffRemove: "#e06c75",
  diffHunk: "#828bb8",
  onAccent: "#0a1a2b",
  raised: "#1b2133",
  raisedHigh: "#232b42",
  selectedBand: "#31456f",
  page: "#141622",
  diffAddBand: "#16302f",
  diffRemoveBand: "#35202b",
  flameLow: "#ee9c34",
  flameHigh: "#ffeaa8",
  core: "#b9d1ff",
  glow: "#2f6fd0",
};

/** Each coding tool's own colour, the solid voices of the web app, matched by a word in its name. */
const VOICES: readonly (readonly [string, string])[] = [
  ["claude", "#f08a63"],
  ["codex", "#7fb1f7"],
  ["antigravity", "#9aaaf0"],
  ["agy", "#9aaaf0"],
  ["opencode", "#6fcfb0"],
  ["qwen", "#e3b866"],
];
const DEFAULT_VOICE = "#9aa8bf";

/** The colour that stands for a coding tool wherever its name appears. */
export function voiceColor(name: string | undefined): string {
  const lower = (name ?? "").toLowerCase();
  return VOICES.find(([word]) => lower.includes(word))?.[1] ?? DEFAULT_VOICE;
}

export interface ThemeInput {
  readonly noColor?: boolean;
  readonly ascii?: boolean;
  readonly env?: NodeJS.ProcessEnv;
}

export interface Theme {
  readonly palette: Palette;
  readonly glyphs: Glyphs;
  readonly styler: AnsiStyler;
  readonly unicode: boolean;
  /** False when the owner asked for a still screen; art and borders then hold one pose. */
  readonly motion: boolean;
}

/**
 * Decides whether the terminal can be asked for colour at all. Truecolor is assumed where colour is
 * allowed, which is right for Windows Terminal, VS Code, WezTerm and tmux with `Tc`; the only
 * degradation this app needs is "colour off", which `NO_COLOR` and a dumb terminal both mean.
 */
export function detectColor(env: NodeJS.ProcessEnv): boolean {
  if ((env.NO_COLOR ?? "").trim().length > 0) return false;
  const term = (env.TERM ?? "").trim().toLowerCase();
  return term !== "dumb";
}

/** ASCII glyphs when the owner asked, or when the terminal is too limited for the box drawing set. */
export function detectUnicode(env: NodeJS.ProcessEnv): boolean {
  const asked = (env.APP_TUI_ASCII ?? "").trim().toLowerCase();
  if (asked === "1" || asked === "true") return false;
  const term = (env.TERM ?? "").trim().toLowerCase();
  if (term === "dumb") return false;
  return true;
}

/** Motion is on unless `APP_TUI_MOTION` turns it off. */
export function detectMotion(env: NodeJS.ProcessEnv): boolean {
  const asked = (env.APP_TUI_MOTION ?? "").trim().toLowerCase();
  return !(asked === "0" || asked === "false" || asked === "off" || asked === "no");
}

/** Builds the theme the workbench paints with. */
export function createTheme(input: ThemeInput = {}): Theme {
  const env = input.env ?? {};
  const noColor = input.noColor ?? !detectColor(env);
  const unicode = !(input.ascii ?? !detectUnicode(env));
  const styler = createAnsiStyler(noColor);
  return {
    palette: DARK_PALETTE,
    glyphs: unicode ? UNICODE_GLYPHS : ASCII_GLYPHS,
    // SGR 2 is drawn anywhere from invisible to unchanged, so quiet text is a real colour instead.
    styler: { ...styler, dim: (text) => styler.fgHex(DARK_PALETTE.muted, text) },
    motion: detectMotion(env),
    unicode,
  };
}

/** The spinner cell for a frame counter, so a running turn visibly moves. */
export function spinnerGlyph(theme: Theme, frame: number): string {
  const set = theme.glyphs.spinner;
  return set[((frame % set.length) + set.length) % set.length] ?? theme.glyphs.still;
}

/** A mode's colour, matching the web app's plan/full tint. */
export function modeColor(palette: Palette, mode: string): string {
  if (mode === "plan") return palette.plan;
  if (mode === "full" || mode === "auto") return palette.full;
  return palette.muted;
}
