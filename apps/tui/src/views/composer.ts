import type { Attachment, PermissionMode, TokenUsage } from "@chorus/core";

import { padEndVisible, truncateText, visibleWidth } from "@/ui/ansi.js";
import type { AnsiStyler } from "@/ui/ansi.js";
import type { PasteEntry } from "@/ui/paste.js";
import { gradientMeter, mixHex, paintCells } from "@/ui/gradient.js";
import { band, splitRow } from "@/ui/rows.js";
import { cursorPosition, wrapInput, type TextInput } from "@/ui/textInput.js";
import type { Glyphs, Palette } from "@/ui/theme.js";
import { modeColor, voiceColor } from "@/ui/theme.js";

export interface SlashCommand {
  readonly name: string;
  readonly description: string;
  /** True when the command takes the rest of the line as an argument. */
  readonly argument?: string;
}

/** Every slash command the composer understands. Kept in sync with the help overlay. */
export const SLASH_COMMANDS: readonly SlashCommand[] = [
  { name: "/plan", description: "Plan mode: read-only, proposes a plan" },
  { name: "/ask", description: "Ask before every edit and command" },
  { name: "/edits", description: "Allow file edits, ask for commands" },
  { name: "/full", description: "Full autonomy, no prompts" },
  { name: "/auto", description: "The agent decides when to ask" },
  { name: "/model", description: "Switch this thread's model" },
  { name: "/resume", description: "Open a thread from this project" },
  { name: "/section", description: "Open a section: teams, usage, settings…" },
  { name: "/teams", description: "Team runs: plan, tasks, approvals" },
  { name: "/councils", description: "Councils and their decisions" },
  { name: "/layers", description: "GrokBot topology and scorecard" },
  { name: "/playbook", description: "What Uriel learned from its team runs" },
  { name: "/workflows", description: "Workflows, runs and questions" },
  { name: "/schedules", description: "Scheduled tasks" },
  { name: "/timers", description: "Timers and send later" },
  { name: "/usage", description: "Tokens and cost across tools" },
  { name: "/settings", description: "Providers, backends, devices" },
  { name: "/files", description: "Search, read and edit files" },
  { name: "/pr", description: "Pull requests: comment and merge" },
  { name: "/terminal", description: "A shell in the workspace (Ctrl+] returns)" },
  { name: "/new", description: "Start a thread in a project or scratch" },
  { name: "/fork", description: "Copy this thread into a new one" },
  { name: "/diff", description: "Show the thread's changes" },
  { name: "/revert", description: "Undo the last turn from its checkpoint" },
  { name: "/attach", description: "Attach a file: /attach <path>", argument: "<path>" },
  { name: "/rename", description: "Rename this thread: /rename <title>", argument: "<title>" },
  { name: "/light", description: "Leave your own setup out, or bring it back" },
  {
    name: "/remember",
    description: "Write one line into the project's CLAUDE.md or AGENTS.md",
    argument: "<text>",
  },
  { name: "/pin", description: "Pin or unpin this thread" },
  { name: "/settle", description: "Settle or reopen this thread" },
  { name: "/archive", description: "Archive this thread" },
  { name: "/delete", description: "Delete this thread" },
  { name: "/usage-limits", description: "Show this provider's quota windows" },
  { name: "/clear", description: "Clear the draft" },
  { name: "/help", description: "Keys and commands" },
  { name: "/exit", description: "Leave the workbench" },
  { name: "/quit", description: "Alias of /exit" },
];

/** Commands whose rest-of-line is an argument rather than a search. */
const ARGUMENT_COMMANDS = new Set(["/attach", "/rename", "/remember"]);

export interface SlashMatch {
  readonly command: SlashCommand;
  readonly selected: boolean;
}

/**
 * The slash menu for the current draft, or an empty list. The menu is open while the whole draft is
 * one command being typed; a space closes it. Names that start with the query come first, then names
 * that only contain it.
 */
export function slashMatches(draft: TextInput, index: number): SlashMatch[] {
  const match = /^\s*\/([a-z-]*)$/i.exec(draft.text);
  if (match === null) return [];
  const query = (match[1] ?? "").toLowerCase();
  const starts = SLASH_COMMANDS.filter((command) => command.name.startsWith(`/${query}`));
  const contains = SLASH_COMMANDS.filter(
    (command) => !starts.includes(command) && command.name.includes(query),
  );
  const matches = [...starts, ...contains];
  const clamped = Math.max(0, Math.min(index, matches.length - 1));
  return matches.map((command, position) => ({ command, selected: position === clamped }));
}

/** Splits `/name rest` into its command and argument; null when the draft is not a command. */
export function parseSlash(draft: TextInput): { name: string; argument: string } | null {
  const match = /^\s*\/([a-z-]+)(?:\s+([\s\S]*))?$/i.exec(draft.text);
  if (match === null) return null;
  return { name: `/${(match[1] ?? "").toLowerCase()}`, argument: (match[2] ?? "").trim() };
}

/** True when this command reads the rest of the line as an argument. */
export function takesArgument(name: string): boolean {
  return ARGUMENT_COMMANDS.has(name);
}

export function modeLabel(mode: PermissionMode): string {
  switch (mode) {
    case "plan":
      return "plan";
    case "ask":
      return "ask";
    case "edits":
      return "edits";
    case "auto":
      return "auto";
    case "full":
      return "full";
  }
}

function compact(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (value >= 1_000) return `${Math.round(value / 1_000)}k`;
  return String(value);
}

/** `12k / 200k` when the provider reports a window, otherwise the message totals. */
export function contextLabel(tokens: TokenUsage | null): string {
  if (tokens === null) return "";
  if (tokens.contextTokens !== undefined && tokens.contextWindow !== undefined) {
    return `${compact(tokens.contextTokens)}/${compact(tokens.contextWindow)}`;
  }
  const total = tokens.inputTokens + tokens.outputTokens;
  return total === 0 ? "" : `${compact(total)} tok`;
}

export interface ComposerOptions {
  readonly width: number;
  readonly styler: AnsiStyler;
  readonly palette: Palette;
  readonly glyphs: Glyphs;
  readonly draft: TextInput;
  readonly title: string;
  readonly model: string;
  /** The provider's label, shown next to the model in the metadata row. */
  readonly provider?: string;
  /** The reasoning effort, shown after the provider when the model has one. */
  readonly effort?: string | null;
  readonly mode: PermissionMode;
  /** True when the thread's sessions leave out the owner's own setup. */
  readonly light?: boolean;
  readonly branch: string | null;
  readonly tokens: TokenUsage | null;
  readonly busy: boolean;
  /** Message shown instead of the key hints, such as a validation error. */
  readonly hint?: string | null;
  /** Index of the highlighted slash command. */
  readonly slashIndex: number;
  readonly maxDraftRows?: number;
  /** Files attached to the draft, shown as chips above the input. */
  readonly attachments?: readonly Attachment[];
  /** Long pastes folded into the draft, shown as chips above the input. */
  readonly pastes?: readonly PasteEntry[];
  /** True while a request waits for the owner; the frame turns gold and nothing else does. */
  readonly attention?: boolean;
  /** Frame counter for the light that travels round the frame while a turn runs. */
  readonly phase?: number;
  /** Most commands the slash menu lists at once. */
  readonly maxMenuRows?: number;
}

export interface ComposerRender {
  /** Leading rows of `lines` that belong to the slash menu, which floats over what is above. */
  readonly menuRows: number;
  readonly lines: string[];
  /** Row of the caret within `lines`. */
  readonly cursorRow: number;
  /** One-based column of the caret within the full screen row. */
  readonly cursorCol: number;
}

const COMET_TAIL = 26;

/** The frame's colour at a distance along its edge, clockwise from the top left corner. */
function frameColor(options: ComposerOptions, width: number, height: number) {
  const { palette } = options;
  const perimeter = 2 * width + 2 * height;
  const head = ((options.phase ?? 0) * 3) % perimeter;
  return (position: number, column: number): string => {
    if (options.attention === true) return palette.warn;
    const calm = mixHex(palette.accent, palette.border, (column / width) * 0.9);
    if (!options.busy) return calm;
    const behind = (head - position + perimeter) % perimeter;
    if (behind >= COMET_TAIL) return mixHex(palette.border, palette.accent, 0.25);
    const heat = 1 - behind / COMET_TAIL;
    return mixHex(
      mixHex(palette.border, palette.flameLow, Math.min(1, heat * 1.6)),
      palette.flameHigh,
      Math.max(0, heat * 2 - 1),
    );
  };
}

function slashMenu(options: ComposerOptions, width: number): string[] {
  const { styler, palette } = options;
  const matches = slashMatches(options.draft, options.slashIndex);
  if (matches.length === 0) return [];
  const limit = Math.max(1, options.maxMenuRows ?? 8);
  const selected = matches.findIndex((match) => match.selected);
  const first = Math.max(0, Math.min(matches.length - limit, selected - Math.floor(limit / 2)));
  const inner = width - 2;
  const rows = matches.slice(first, first + limit).map((match) => {
    const name = match.command.name.padEnd(15);
    const text = match.selected
      ? `› ${styler.bold(name)} ${match.command.description}`
      : `  ${styler.fgHex(palette.accent, name)} ${styler.dim(match.command.description)}`;
    return ` ${band(styler, match.selected ? palette.selectedBand : palette.raised, text, inner)} `;
  });
  const hint = splitRow(
    styler.dim("  ↑↓ choose   enter run   tab complete"),
    styler.dim(`${selected + 1}/${matches.length} `),
    inner,
  );
  rows.push(` ${band(styler, palette.raised, hint, inner)} `);
  return rows;
}

function chipRows(options: ComposerOptions, width: number): string[] {
  const { styler, palette } = options;
  const chips: string[] = [];
  let imageIndex = 0;
  for (const attachment of options.attachments ?? []) {
    if (attachment.kind === "image") imageIndex += 1;
    const label =
      attachment.kind === "image"
        ? `[Image #${imageIndex}] ${truncateText(attachment.name, 18)}`
        : `[File] ${truncateText(attachment.name, 24)}`;
    chips.push(styler.bgHex(palette.selectedBand, styler.fgHex(palette.text, ` ${label} `)));
  }
  for (const paste of options.pastes ?? []) {
    chips.push(styler.bgHex(palette.page, styler.fgHex(palette.accent, ` ${paste.placeholder} `)));
  }
  const rows: string[] = [];
  let line = "";
  for (const chip of chips) {
    if (line !== "" && visibleWidth(line) + 1 + visibleWidth(chip) > width) {
      rows.push(line);
      line = "";
    }
    line += line === "" ? chip : ` ${chip}`;
  }
  if (line !== "") rows.push(line);
  return rows;
}

/**
 * The prompt box: a double-line frame with the session title set into the top edge, the draft on a
 * raised surface inside, and mode, model, provider, effort and context set into the bottom edge. The
 * frame is blue at rest, carries a moving light while a turn runs, and is gold only when the owner
 * has to answer something.
 */
export function renderComposer(options: ComposerOptions): ComposerRender {
  const { styler, palette } = options;
  const width = Math.max(20, options.width);
  const inner = width - 2;
  const textWidth = Math.max(8, inner - 2);

  const allRows = wrapInput(options.draft, textWidth);
  const caret = cursorPosition(options.draft, textWidth);
  const maxRows = Math.max(1, options.maxDraftRows ?? 6);
  const overflow = Math.max(0, allRows.length - maxRows);
  const firstVisible = Math.max(0, Math.min(overflow, caret.row - maxRows + 1));

  const chips = chipRows(options, textWidth);
  const content = [...chips];
  if (options.draft.text === "") {
    content.push(styler.dim(options.busy ? "Type to steer the running turn…" : "Ask anything…"));
  } else {
    content.push(...allRows.slice(firstVisible, firstVisible + maxRows));
  }

  const height = content.length;
  const colorAt = frameColor(options, width, height);
  const top = (text: string, from: number): string =>
    paintCells(styler, text, (index) => colorAt(from + index, from + index));
  const bottom = (text: string, from: number): string =>
    paintCells(styler, text, (index) => colorAt(2 * width + height - (from + index), from + index));

  const body = content.map((row, index) => {
    const left = styler.fgHex(colorAt(2 * width + 2 * height - index, 0), "║");
    const right = styler.fgHex(colorAt(width + index, width), "║");
    const text = padEndVisible(truncateText(row, textWidth), textWidth);
    return `${left}${styler.bgHex(palette.raised, ` ${text} `)}${right}`;
  });

  const title = ` ${truncateText(options.title, Math.max(4, inner - 6))} `;
  const titleEnd = 2 + visibleWidth(title);
  const topRow =
    top("╔═", 0) +
    styler.bold(styler.fgHex(palette.text, title)) +
    top(`${"═".repeat(Math.max(0, width - titleEnd - 1))}╗`, titleEnd);

  const context = contextLabel(options.tokens);
  const used = options.tokens?.contextTokens;
  const window = options.tokens?.contextWindow;
  const meter =
    width >= 72 && !styler.noColor && used !== undefined && window !== undefined && window > 0
      ? `${gradientMeter(styler, used / window, 8, [palette.accent, palette.flameLow], palette.border)} `
      : "";
  const contextText = context === "" ? "" : ` ${meter}${styler.dim(context)} `;
  const metaParts: string[] = [
    styler.bold(styler.fgHex(modeColor(palette, options.mode), modeLabel(options.mode))),
    ...(options.light === true ? [styler.fgHex(palette.text, "light")] : []),
    styler.fgHex(palette.text, truncateText(options.model, 28)),
  ];
  if (options.provider !== undefined && options.provider !== "") {
    metaParts.push(styler.fgHex(voiceColor(options.provider), options.provider));
  }
  if (options.effort !== undefined && options.effort !== null && options.effort !== "") {
    metaParts.push(styler.dim(options.effort));
  }
  const metaRoom = Math.max(4, inner - visibleWidth(contextText) - 4);
  const meta = ` ${truncateText(metaParts.join(styler.fgHex(palette.border, " · ")), metaRoom)} `;
  const metaEnd = 2 + visibleWidth(meta);
  const fill = Math.max(0, width - metaEnd - visibleWidth(contextText) - 1);
  const bottomRow =
    bottom("╚═", 0) +
    meta +
    bottom("═".repeat(fill), metaEnd) +
    contextText +
    bottom("╝", width - 1);

  const menu = slashMenu(options, width);
  const hint =
    options.hint === undefined || options.hint === null || options.hint === ""
      ? []
      : [`  ${styler.fgHex(palette.warn, truncateText(options.hint, width - 4))}`];

  return {
    menuRows: menu.length,
    lines: [...menu, topRow, ...body, bottomRow, ...hint],
    cursorRow: menu.length + 1 + chips.length + Math.max(0, caret.row - firstVisible),
    // The frame and one space come before the text, and the column is one-based.
    cursorCol: 3 + caret.column,
  };
}
