import {
  newestText,
  type Failure,
  type Run,
  type ThreadItem,
  type ThreadSnapshot,
  type TurnItem,
} from "@chorus/core";

import { cleanText, truncateText, visibleWidth, wrapText } from "@/ui/ansi.js";
import { cutToRows } from "@/ui/frame.js";
import { shimmerText } from "@/ui/gradient.js";
import { renderMarkdown } from "@/ui/markdown.js";
import { band, fadingRule, splitRow } from "@/ui/rows.js";
import { spinnerGlyph, type Theme } from "@/ui/theme.js";
import { itemsByRun, withOwnMessage } from "./ownMessage.js";
import { groupHeading, groupWork, isLive, type WorkGroup } from "./workGroups.js";

export interface TranscriptOptions {
  /** Cells available to a card, excluding the two-cell gutter this module adds. */
  readonly width: number;
  readonly theme: Theme;
  /** What running commands, thoughts and replies have streamed, keyed by the item id. */
  readonly liveOutput?: Readonly<Record<string, string>>;
  /** Item ids the owner collapsed with `Tab`/`z`. */
  readonly collapsed?: ReadonlySet<string>;
  /** Ids of open groups, and of output, tool results and diffs shown in full. */
  readonly expanded?: ReadonlySet<string>;
  /** How a fold is worked here: "click" or "z". Without it no hint is drawn. */
  readonly foldKey?: string;
  /** Milliseconds since the epoch, for the wait and elapsed labels. */
  readonly now?: number;
  /** Spinner frame while something runs. */
  readonly frame?: number;
  /** How many output lines a command card keeps; the newest are kept. */
  readonly outputLines?: number;
  /** Model label shown on an assistant card, usually the run's model. */
  readonly modelLabel?: string;
  /** The thread's working directory; a command names its own only when it ran somewhere else. */
  readonly cwd?: string;
}

const GUTTER = "  ";
/** Output lines kept by default: a success needs a glance, a failure needs reading. */
const SUCCESS_OUTPUT_LINES = 3;
const OPEN_OUTPUT_LINES = 10;

const COMMAND_LINES = 5;
const DIFF_LINES = 12;
const TOOL_INPUT_LINES = 2;
const TOOL_RESULT_LINES = 3;
const FAILED_RESULT_LINES = 8;
const THOUGHT_LINES = 2;

function isOpen(item: TurnItem, options: TranscriptOptions): boolean {
  return options.expanded?.has(item.id) ?? false;
}

function openHint(options: TranscriptOptions): string {
  return options.foldKey === undefined ? "" : ` · ${options.foldKey} to open`;
}

/** The last row of an opened item, so a long one can be closed from its end. */
function closeRow(item: TurnItem, options: TranscriptOptions): string[] {
  if (options.foldKey === undefined || !isOpen(item, options)) return [];
  return [GUTTER + options.theme.styler.dim(`${options.foldKey} to close`)];
}

/** Plain text as rows: cut short with an ellipsis, or wrapped so that nothing is lost. */
function textRows(line: string, width: number, open: boolean): string[] {
  return open ? cutToRows(line, Math.max(4, width)) : [truncateLine(line, width)];
}

/** Wraps body text into the content column. */
function wrapBody(text: string, width: number): string[] {
  return wrapText(text, Math.max(8, width - 4));
}

function markdown(text: string, width: number, options: TranscriptOptions): string[] {
  return renderMarkdown(text, {
    width: Math.max(8, width - 4),
    styler: options.theme.styler,
    palette: options.theme.palette,
    indent: "",
  });
}

function truncateLine(text: string, width: number): string {
  return truncateText(text, Math.max(4, width));
}

function countChanges(diff: string | undefined): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of (diff ?? "").split("\n")) {
    if (line.startsWith("+") && !line.startsWith("+++")) added += 1;
    else if (line.startsWith("-") && !line.startsWith("---")) removed += 1;
  }
  return { added, removed };
}

function changeTotals(
  counts: { added: number; removed: number },
  options: TranscriptOptions,
): string {
  const { styler, palette } = options.theme;
  return [
    counts.added > 0 ? styler.fgHex(palette.diffAdd, `+${counts.added}`) : "",
    counts.removed > 0 ? styler.fgHex(palette.diffRemove, `−${counts.removed}`) : "",
  ]
    .filter((part) => part !== "")
    .join(" ");
}

function fileChangeLines(
  item: Extract<TurnItem, { type: "file_change" }>,
  options: TranscriptOptions,
): string[] {
  const { styler, palette } = options.theme;
  const lines: string[] = [];
  const mark = styler.fgHex(palette.accent, "±");
  const many = item.changes.length !== 1;
  const open = isOpen(item, options);
  if (many) {
    const counts = item.changes.map((change) => countChanges(change.diff));
    const totals = {
      added: counts.reduce((sum, count) => sum + count.added, 0),
      removed: counts.reduce((sum, count) => sum + count.removed, 0),
    };
    lines.push(
      splitRow(
        `${mark} ${styler.bold(`${item.changes.length} files changed`)}`,
        changeTotals(totals, options),
        options.width,
      ),
    );
  }
  for (const change of item.changes) {
    const move = change.movePath === undefined ? "" : ` → ${change.movePath}`;
    const path = cleanText(change.path + move);
    const kind =
      change.kind === "delete"
        ? styler.fgHex(palette.diffRemove, " deleted")
        : change.kind === "add"
          ? styler.fgHex(palette.diffAdd, " new")
          : "";
    lines.push(
      splitRow(
        `${many ? " " : mark} ${styler.bold(path)}${kind}`,
        changeTotals(countChanges(change.diff), options),
        options.width,
      ),
    );
    if (change.diff !== undefined && change.diff !== "") {
      const body = diffLines(
        change.diff,
        { ...options, width: options.width - 2 },
        open ? Infinity : DIFF_LINES,
        open,
      );
      lines.push(...body.map((line) => GUTTER + line));
    }
  }
  lines.push(...closeRow(item, options));
  return lines;
}

const DIFF_PREAMBLE = /^(diff --git|index |--- |\+\+\+ |\\ No newline)/;

/**
 * Colours a unified diff: tinted additions and removals with their line numbers, the rest quiet.
 * `wrap` continues a long line on the next row instead of cutting it.
 */
export function diffLines(
  diff: string,
  options: TranscriptOptions,
  limit: number,
  wrap: boolean = false,
): string[] {
  const { styler, palette } = options.theme;
  const all = cleanText(diff)
    .replace(/\n$/, "")
    .split("\n")
    .filter((line) => !DIFF_PREAMBLE.test(line));
  let before = 0;
  let after = 0;
  const numbered = all.map((line) => {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
    if (hunk !== null) {
      before = Number(hunk[1]);
      after = Number(hunk[2]);
      return { line, number: "" };
    }
    if (line.startsWith("+")) return { line, number: String(after++) };
    if (line.startsWith("-")) return { line, number: String(before++) };
    before += 1;
    return { line, number: String(after++) };
  });
  const gutter = Math.max(2, ...numbered.map((row) => row.number.length));
  const shown = numbered.slice(0, limit);
  const lines = shown.flatMap(({ line, number }) => {
    if (line.startsWith("@@"))
      return styler.fgHex(palette.diffHunk, truncateLine(line, options.width));
    return textRows(line, options.width - gutter - 1, wrap).map((text, index) => {
      const label = styler.fgHex(palette.dim, `${(index === 0 ? number : "").padStart(gutter)} `);
      if (line.startsWith("+")) {
        const row = label + styler.fgHex(palette.diffAdd, text);
        return band(styler, palette.diffAddBand, row, options.width);
      }
      if (line.startsWith("-")) {
        const row = label + styler.fgHex(palette.diffRemove, text);
        return band(styler, palette.diffRemoveBand, row, options.width);
      }
      return label + styler.dim(text);
    });
  });
  const hidden = all.length - shown.length;
  if (hidden > 0) {
    lines.push(styler.dim(`… ${hidden} more line${hidden === 1 ? "" : "s"}${openHint(options)}`));
  }
  return lines;
}

function samePath(a: string, b: string): boolean {
  const normal = (path: string): string =>
    path.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  return normal(a) === normal(b);
}

type CommandItem = Extract<TurnItem, { type: "command" }>;

function commandOutput(item: CommandItem, options: TranscriptOptions): string[] {
  const live = options.liveOutput?.[item.id];
  const output = live !== undefined && live !== "" ? live : (item.outputPreview ?? "");
  return output.trim() === "" ? [] : cleanText(output).replace(/\n+$/, "").split("\n");
}

function outputLimit(item: CommandItem, options: TranscriptOptions): number {
  const isSuccess = item.status === "completed" && (item.exitCode ?? 0) === 0;
  return options.outputLines ?? (isSuccess ? SUCCESS_OUTPUT_LINES : OPEN_OUTPUT_LINES);
}

function commandLines(
  item: Extract<TurnItem, { type: "command" }>,
  options: TranscriptOptions,
): string[] {
  const { styler, palette } = options.theme;
  const running = item.status === "running" || item.status === "pending";
  const exit = item.exitCode;
  const failed = !running && ((exit !== undefined && exit !== 0) || item.status === "failed");
  const status = running
    ? styler.fgHex(palette.accent, `${spinnerGlyph(options.theme, options.frame ?? 0)} running`)
    : exit === undefined
      ? ""
      : styler.fgHex(failed ? palette.danger : palette.ok, `exit ${exit}`);
  const markColor = running ? palette.accent : failed ? palette.danger : palette.ok;
  const [firstLine = "", ...moreLines] = cleanText(item.command).split("\n");
  const open = isOpen(item, options);
  const shownCommand = open ? moreLines : moreLines.slice(0, COMMAND_LINES);
  const lines = [
    splitRow(`${styler.fgHex(markColor, "$")} ${styler.bold(firstLine)}`, status, options.width),
    ...shownCommand.flatMap((line) =>
      textRows(line, options.width - 2, open).map((row) => GUTTER + styler.dim(row)),
    ),
  ];
  const hiddenCommand = moreLines.length - shownCommand.length;
  if (hiddenCommand > 0) lines.push(GUTTER + styler.dim(`… ${hiddenCommand} more lines`));
  if (item.cwd !== undefined && item.cwd !== "" && !samePath(item.cwd, options.cwd ?? "")) {
    lines.push(GUTTER + styler.dim(truncateLine(`in ${cleanText(item.cwd)}`, options.width - 2)));
  }

  const all = commandOutput(item, options);
  if (all.length > 0) {
    const shown = open ? all : all.slice(-outputLimit(item, options));
    const hidden = all.length - shown.length;
    const bar = styler.fgHex(failed ? palette.danger : palette.border, "│ ");
    if (hidden > 0) {
      lines.push(
        GUTTER +
          bar +
          styler.dim(`… ${hidden} earlier line${hidden === 1 ? "" : "s"}${openHint(options)}`),
      );
    }
    for (const line of shown) {
      for (const text of textRows(line, options.width - 4, open)) {
        lines.push(GUTTER + bar + (failed ? text : styler.dim(text)));
      }
    }
    if (item.outputTruncated) lines.push(GUTTER + bar + styler.dim("(output truncated)"));
  }
  lines.push(...closeRow(item, options));
  return lines;
}

function toolLines(
  item: Extract<TurnItem, { type: "tool_call" }>,
  options: TranscriptOptions,
): string[] {
  const { styler, palette } = options.theme;
  const running = item.status === "running" || item.status === "pending";
  const failed = item.status === "failed";
  const mark = running
    ? styler.fgHex(palette.accent, spinnerGlyph(options.theme, options.frame ?? 0))
    : styler.fgHex(failed ? palette.danger : palette.muted, failed ? "✗" : "◇");
  const kind = item.kind === "other" ? "" : styler.fgHex(palette.dim, item.kind);
  const lines = [
    splitRow(
      `${mark} ${styler.bold(cleanText(item.toolName))} ${styler.dim(cleanText(item.title).replace(/\n/g, " "))}`,
      failed ? styler.fgHex(palette.danger, "failed") : kind,
      options.width,
    ),
  ];
  const bar = GUTTER + styler.fgHex(failed ? palette.danger : palette.border, "│ ");
  for (const [text, limit] of [
    [item.inputPreview, TOOL_INPUT_LINES],
    [item.resultPreview, failed ? FAILED_RESULT_LINES : TOOL_RESULT_LINES],
  ] as const) {
    if (text === undefined || text === "") continue;
    lines.push(
      ...limitLines(text, limit, options, isOpen(item, options)).map((line) => bar + line),
    );
  }
  lines.push(...closeRow(item, options));
  return lines;
}

function limitLines(
  text: string,
  limit: number,
  options: TranscriptOptions,
  open: boolean,
): string[] {
  const { styler } = options.theme;
  const all = cleanText(text).split("\n");
  const kept = open ? all : all.slice(0, limit);
  const shown = kept.flatMap((line) =>
    textRows(line, options.width - 4, open).map((row) => styler.dim(row)),
  );
  const hidden = all.length - kept.length;
  if (hidden > 0) shown.push(styler.dim(`… ${hidden} more${openHint(options)}`));
  return shown;
}

function todoLines(
  item: Extract<TurnItem, { type: "todo_list" }>,
  options: TranscriptOptions,
): string[] {
  const { styler, palette } = options.theme;
  const done = item.entries.filter((entry) => entry.status === "completed").length;
  const progress = item.entries
    .map((entry) =>
      styler.fgHex(
        entry.status === "completed"
          ? palette.ok
          : entry.status === "in_progress"
            ? palette.accent
            : palette.border,
        "━",
      ),
    )
    .join("");
  const lines = [
    splitRow(
      `${styler.fgHex(palette.muted, "◇")} ${styler.bold("Todos")} ${styler.dim(`${done}/${item.entries.length}`)}`,
      item.entries.length <= 24 ? progress : "",
      options.width,
    ),
  ];
  for (const entry of item.entries) {
    const mark =
      entry.status === "completed"
        ? styler.fgHex(palette.ok, "✓")
        : entry.status === "in_progress"
          ? styler.fgHex(palette.accent, "▸")
          : styler.fgHex(palette.dim, "○");
    const text = truncateLine(cleanText(entry.text).replace(/\n/g, " "), options.width - 4);
    const label =
      entry.status === "completed"
        ? styler.dim(text)
        : entry.status === "in_progress"
          ? styler.bold(text)
          : text;
    lines.push(`${GUTTER}${mark} ${label}`);
  }
  return lines;
}

function errorLines(
  item: Extract<TurnItem, { type: "error" }>,
  options: TranscriptOptions,
): string[] {
  const { styler, palette } = options.theme;
  const failure = item.failure;
  const head = `${styler.fgHex(palette.danger, "✗")} ${styler.fgHex(palette.danger, styler.bold(failure.class))}`;
  const meta = [failure.retryable ? "retryable" : "not retryable", failure.code]
    .filter((part) => part !== undefined && part !== "")
    .join(" · ");
  return [head + (meta === "" ? "" : " " + styler.dim(meta)), ...failureLines(failure, options)];
}

/** What went wrong, and when the limit resets if that is known. */
function failureLines(failure: Failure, options: TranscriptOptions): string[] {
  const { styler, palette } = options.theme;
  const lines = wrapText(cleanText(failure.message), Math.max(8, options.width - 4)).map(
    (line) => GUTTER + styler.fgHex(palette.danger, line),
  );
  if (failure.resetsAt !== undefined) {
    lines.push(GUTTER + styler.dim(`resets ${new Date(failure.resetsAt).toLocaleString()}`));
  }
  return lines;
}

function planLines(
  item: Extract<TurnItem, { type: "proposed_plan" }>,
  options: TranscriptOptions,
): string[] {
  const { styler, palette } = options.theme;
  const lines = [
    `${styler.fgHex(palette.plan, "┌")} ${styler.bold("Plan")} ${styler.dim("— waiting for your approval")}`,
    ...markdown(item.markdown, options.width, options).map(
      (line) => `${styler.fgHex(palette.plan, "│")} ${line}`,
    ),
    styler.fgHex(palette.plan, "└"),
  ];
  return lines;
}

/** The saved text, or the fuller live one while the thought or reply is still being written. */
function writtenText(
  item: Extract<TurnItem, { type: "reasoning" | "assistant_message" }>,
  options: TranscriptOptions,
): string {
  return item.streaming ? newestText(item.text, options.liveOutput?.[item.id]) : item.text;
}

function reasoningLines(
  item: Extract<TurnItem, { type: "reasoning" }>,
  options: TranscriptOptions,
): string[] {
  const { styler, palette } = options.theme;
  const collapsed = options.collapsed?.has(item.id) ?? true;
  const streaming = item.streaming;
  const head = streaming
    ? `${styler.fgHex(palette.plan, spinnerGlyph(options.theme, options.frame ?? 0))} ${shimmerText(styler, "Thinking", options.frame ?? 0, palette.plan, "#ffffff")}`
    : `${styler.fgHex(palette.plan, "◇")} ${styler.dim("Thought")}`;
  const all = cleanText(writtenText(item, options))
    .split("\n")
    .filter((line) => line.trim() !== "");
  const limit = collapsed ? THOUGHT_LINES : all.length;
  const shown = all.slice(-limit);
  const lines = [head];
  for (const line of shown) {
    lines.push(GUTTER + styler.italic(styler.dim(truncateLine(line, options.width - 4))));
  }
  if (all.length > shown.length) {
    lines.push(GUTTER + styler.dim(`… ${all.length - shown.length} more${openHint(options)}`));
  }
  return lines;
}

/** True when the short form of an item leaves something out, so opening it shows more. */
function canFold(item: TurnItem, options: TranscriptOptions): boolean {
  const isCut = (lines: readonly string[], limit: number, width: number): boolean =>
    lines.length > limit || lines.some((line) => visibleWidth(line) > Math.max(4, width));
  const split = (text: string | undefined): string[] => cleanText(text ?? "").split("\n");
  switch (item.type) {
    case "command":
      return (
        isCut(split(item.command).slice(1), COMMAND_LINES, options.width - 2) ||
        isCut(commandOutput(item, options), outputLimit(item, options), options.width - 4)
      );
    case "tool_call": {
      const limit = item.status === "failed" ? FAILED_RESULT_LINES : TOOL_RESULT_LINES;
      return (
        isCut(split(item.inputPreview), TOOL_INPUT_LINES, options.width - 4) ||
        isCut(split(item.resultPreview), limit, options.width - 4)
      );
    }
    case "file_change":
      return item.changes.some((change) => {
        const lines = split(change.diff?.replace(/\n$/, "")).filter(
          (line) => !DIFF_PREAMBLE.test(line),
        );
        // Line numbers take at least two cells and a space, inside the gutter.
        return isCut(lines, DIFF_LINES, options.width - 5);
      });
    case "reasoning":
      return (
        split(writtenText(item, options)).filter((line) => line.trim() !== "").length >
        THOUGHT_LINES
      );
    default:
      return false;
  }
}

/** Renders one transcript item as zero or more styled lines, gutter included. */
export function renderTurnItem(item: TurnItem, options: TranscriptOptions): string[] {
  const { styler, palette } = options.theme;
  const width = options.width;

  switch (item.type) {
    case "user_message": {
      const body = wrapBody(cleanText(item.text), width - 2);
      const bar = styler.fgHex(palette.user, "▌");
      const lines = (body.length === 0 ? [""] : body).map(
        (line) => `${GUTTER}${bar}${band(styler, palette.raised, ` ${line}`, width - 3)}`,
      );
      if (item.attachments.length > 0) {
        const names = item.attachments.map((attachment) => attachment.name).join(", ");
        lines.push(GUTTER + styler.dim(`⏎ ${names}`));
      }
      return lines;
    }
    case "assistant_message": {
      const lines: string[] = [];
      const text = writtenText(item, options);
      if (text.trim() !== "") lines.push(...markdown(text, width, options));
      if (item.streaming) lines.push(styler.fgHex(palette.flameHigh, "▊"));
      if (item.status === "failed") lines.push(GUTTER + styler.fgHex(palette.danger, "(failed)"));
      return lines.length > 0 ? lines : [""];
    }
    case "reasoning":
      return reasoningLines(item, options);
    case "todo_list":
      return todoLines(item, options);
    case "proposed_plan":
      return planLines(item, options);
    case "command":
      return commandLines(item, options);
    case "file_change":
      return fileChangeLines(item, options);
    case "tool_call":
      return toolLines(item, options);
    case "subagent": {
      const lines = [
        `${styler.fgHex(palette.agent, "◆")} ${styler.bold(item.name)} ${styler.dim(item.description)}`,
      ];
      if (item.summary !== undefined && item.summary !== "") {
        lines.push(...bodyWithGutter(item.summary, width, styler));
      }
      return lines;
    }
    case "request": {
      const label =
        item.status === "completed"
          ? "answered"
          : item.status === "failed"
            ? "declined"
            : "waiting";
      const colour = item.status === "pending" ? palette.warn : palette.muted;
      return [GUTTER + styler.fgHex(colour, `? request ${label}`)];
    }
    case "error":
      return errorLines(item, options);
    case "notice": {
      const colour = item.level === "warning" ? palette.warn : palette.muted;
      const mark = item.level === "warning" ? "⚠" : "·";
      return wrapText(cleanText(item.text), Math.max(8, width - 2)).map((line, index) =>
        styler.fgHex(colour, `${index === 0 ? mark : " "} ${line}`),
      );
    }
    case "handoff": {
      const lines = [
        `${styler.fgHex(palette.accent, "→")} ${styler.dim(`${item.from.model} → ${item.to.model}`)}`,
      ];
      if (item.summary !== "") lines.push(...bodyWithGutter(item.summary, width, styler));
      return lines;
    }
    default:
      return [styler.dim(`[${(item as { type: string }).type}]`)];
  }
}

function bodyWithGutter(
  text: string,
  width: number,
  styler: TranscriptOptions["theme"]["styler"],
): string[] {
  return wrapText(cleanText(text), Math.max(8, width - 4)).map((line) => GUTTER + styler.dim(line));
}

function elapsed(run: Run, now: number): string {
  const started = run.startedAt === null ? null : Date.parse(run.startedAt);
  if (started === null || !Number.isFinite(started)) return "";
  const ended = run.endedAt === null ? now : Date.parse(run.endedAt);
  const seconds = Math.max(0, Math.round((ended - started) / 1_000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}m ${seconds % 60}s`;
}

/**
 * The line that closes a turn: which model answered, in which mode, how long it took and what it
 * read and wrote. While the turn runs the same line says so, in motion.
 */
export function renderRunSummary(run: Run, options: TranscriptOptions): string {
  const { styler, palette } = options.theme;
  const running = run.status === "running";
  const failed = run.status === "failed";
  const frame = options.frame ?? 0;
  const mark = running
    ? styler.fgHex(palette.flameLow, spinnerGlyph(options.theme, frame))
    : styler.fgHex(failed ? palette.danger : palette.flameLow, failed ? "✗" : "◆");
  const state = running
    ? shimmerText(styler, "Working", frame, palette.flameLow, "#ffffff")
    : run.status === "completed"
      ? ""
      : styler.fgHex(failed ? palette.danger : palette.muted, run.status);
  const tokens =
    run.tokens === null
      ? ""
      : `${compact(run.tokens.inputTokens)} in / ${compact(run.tokens.outputTokens)} out`;
  const facts = [elapsed(run, options.now ?? Date.now()), run.model.model, run.mode, tokens]
    .filter((part) => part !== "")
    .map((part) => styler.dim(part));
  const text = [state, ...facts]
    .filter((part) => part !== "")
    .join(styler.fgHex(palette.border, " · "));
  const label = truncateText(`${GUTTER}${mark} ${text} `, options.width);
  const rule = Math.min(28, options.width - visibleWidth(label));
  return label + fadingRule(styler, options.theme.glyphs.rule, rule, palette.border, palette.page);
}

function compact(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (value >= 1_000) return `${Math.round(value / 1_000)}k`;
  return String(value);
}

/** Prose lines up with the text of cards; cards hang their mark in the margin. */
function itemIndent(item: TurnItem): number {
  if (item.type === "user_message") return 0;
  return item.type === "assistant_message" ? 4 : 2;
}

interface DrawnItem {
  readonly lines: readonly string[];
  readonly foldable: boolean;
}

interface CachedLines {
  readonly key: string;
  readonly theme: TranscriptOptions["theme"];
  readonly drawn: DrawnItem;
}

/** Finished items never change, and a running turn repaints several times a second. */
const settledLines = new WeakMap<TurnItem, CachedLines>();

function drawItem(item: TurnItem, options: TranscriptOptions): DrawnItem {
  const indent = itemIndent(item);
  const inner = { ...options, width: options.width - indent };
  const draw = (): DrawnItem => ({
    foldable: canFold(item, inner),
    lines: renderTurnItem(item, inner).map((line) => " ".repeat(indent) + line),
  });
  const settled = item.status === "completed" || item.status === "failed";
  if (!settled || options.liveOutput?.[item.id] !== undefined) return draw();
  const folded = `${String(options.collapsed?.has(item.id))}|${String(options.expanded?.has(item.id))}`;
  const key = `${options.width}|${folded}|${options.foldKey ?? ""}|${options.outputLines ?? ""}|${options.cwd ?? ""}`;
  const cached = settledLines.get(item);
  if (cached !== undefined && cached.key === key && cached.theme === options.theme) {
    return cached.drawn;
  }
  const drawn = draw();
  settledLines.set(item, { key, theme: options.theme, drawn });
  return drawn;
}

/**
 * Something that opens and closes, on rows `start` up to, not including, `end`. A group covers its
 * open steps too, and only its first row takes a click.
 */
export interface Fold {
  readonly id: string;
  readonly kind: "group" | "thought" | "item";
  readonly start: number;
  readonly end: number;
}

/** Where each item starts, so a search result can be scrolled to, and which ones fold. */
export interface TranscriptLayout {
  /** The group each step belongs to, by item id. */
  readonly groupOf: ReadonlyMap<string, string>;
  readonly folds: readonly Fold[];
  readonly lines: readonly string[];
  readonly itemRows: ReadonlyMap<string, number>;
}

/**
 * The whole transcript: every run in order, its items, and the line that closes it. The steps
 * between two messages fold into one line; those still running stay in view. One-line cards stack; messages and anything taller get a blank row around them. Items whose run is unknown are still drawn, so
 * a partially loaded history never hides work.
 */
export function layoutTranscript(
  snapshot: ThreadSnapshot,
  options: TranscriptOptions,
): TranscriptLayout {
  const byRun = itemsByRun(snapshot.items);
  const { styler } = options.theme;
  const lines: string[] = [];
  const itemRows = new Map<string, number>();
  const groupOf = new Map<string, string>();
  const folds: Fold[] = [];
  if (snapshot.hasOlder) {
    lines.push(`${GUTTER}${styler.dim("↑ older turns are loaded when you scroll up")}`, "");
  }

  const drawItems = (entries: readonly ThreadItem[]): void => {
    let previousTall: boolean | null = null;
    const place = (id: string, drawn: readonly string[], isTall: boolean): number => {
      if (previousTall !== null && (previousTall || isTall)) lines.push("");
      const start = lines.length;
      itemRows.set(id, start);
      for (const line of drawn) lines.push(line);
      previousTall = isTall;
      return start;
    };
    const placeItem = (item: TurnItem): void => {
      const { lines: drawn, foldable } = drawItem(item, options);
      const isMessage = item.type === "user_message" || item.type === "assistant_message";
      const start = place(item.id, drawn, isMessage || drawn.length > 1);
      if (foldable) {
        const kind = item.type === "reasoning" ? "thought" : "item";
        folds.push({ id: item.id, kind, start, end: lines.length });
      }
    };
    const placeGroup = (group: WorkGroup): void => {
      const isGroupOpen = options.expanded?.has(group.id) ?? false;
      const heading = groupHeading(group, isGroupOpen, options.theme);
      if (heading === null) {
        for (const { item } of group.entries) placeItem(item);
        return;
      }
      const row = GUTTER + truncateText(heading, options.width - GUTTER.length);
      const start = place(group.id, [row], isGroupOpen);
      const at = folds.length;
      for (const { item } of group.entries) {
        groupOf.set(item.id, group.id);
        if (isGroupOpen || isLive(item)) placeItem(item);
        else itemRows.set(item.id, start);
      }
      folds.splice(at, 0, { id: group.id, kind: "group", start, end: lines.length });
    };
    for (const block of groupWork(entries)) {
      if (block.kind === "group") placeGroup(block);
      else placeItem(block.entry.item);
    }
  };

  const runs = [...snapshot.runs].sort((a, b) => a.ordinal - b.ordinal);
  const knownRuns = new Set(runs.map((run) => run.id));
  const orphans = snapshot.items.filter((entry) => !knownRuns.has(entry.runId));
  if (orphans.length > 0) {
    drawItems(orphans);
    lines.push("");
  }
  for (const run of runs) {
    const items = withOwnMessage(run, byRun.get(run.id) ?? []);
    if (items.length === 0 && run.status === "queued") continue;
    drawItems(items);
    const { failure } = run;
    const isShown = items.some(
      ({ item }) => item.type === "error" && item.failure.message === failure?.message,
    );
    const reason = failure && !isShown ? failureLines(failure, options) : [];
    lines.push("", renderRunSummary(run, options), ...reason, "", "");
  }
  while (lines[lines.length - 1] === "") lines.pop();
  return { lines, itemRows, groupOf, folds };
}

/** The transcript as rows. */
export function renderTranscript(snapshot: ThreadSnapshot, options: TranscriptOptions): string[] {
  return [...layoutTranscript(snapshot, options).lines];
}
