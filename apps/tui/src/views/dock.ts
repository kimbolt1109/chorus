import {
  needsDeliberateApproval,
  previewDiff,
  type RequestOption,
  type RequestState,
  type RuntimeRequest,
} from "@chorus/core";

import type { AppState } from "@/app/state.js";
import { cleanText, truncateText, visibleWidth, wrapText } from "@/ui/ansi.js";
import type { AnsiStyler } from "@/ui/ansi.js";
import { approvalFacts } from "@/ui/approvalFacts.js";
import { band, keyHints } from "@/ui/rows.js";
import type { Glyphs, Palette } from "@/ui/theme.js";
import { diffLines } from "./transcript.js";
import type { TranscriptOptions } from "./transcript.js";

export interface DockOptions {
  readonly width: number;
  readonly styler: AnsiStyler;
  readonly palette: Palette;
  readonly glyphs: Glyphs;
  readonly transcript: TranscriptOptions;
  /** What each part of a question got so far, and what stands in the prompt. */
  readonly answers: AppState["answers"];
  readonly questionIndex: number;
  readonly draft: string;
  /** The words in the prompt were there before the question. */
  readonly isDraftMessage?: boolean;
  readonly isMessageAside?: boolean;
  readonly now: number;
  /** The approval option Enter would choose. */
  readonly optionIndex?: number;
  /** Rows the screen has for the card. The choices stay, so a short screen drops rows above them. */
  readonly maxRows?: number;
  /** The folder the conversation works in, or null when it is unknown. */
  readonly folder?: string | null;
}

type Approval = Extract<RuntimeRequest, { kind: "approval" }>;

/** A refusal to start on when the agent offers none; it is sent as a plain decline. */
export const REFUSAL: RequestOption = { id: "uriel:decline", label: "Deny", kind: "reject_once" };

/**
 * The choices in the order the arrows walk them. A request that leaves the project or the sandbox
 * starts on a refusal, so that allowing it takes more than one key.
 */
export function dockChoices(request: Approval, folder: string | null): readonly RequestOption[] {
  if (!needsDeliberateApproval(request, folder)) return request.options;
  const isRefusal = ({ kind }: RequestOption) => kind === "reject_once" || kind === "reject_always";
  const refusals = request.options.filter(isRefusal);
  return [
    ...(refusals.length > 0 ? refusals : [REFUSAL]),
    ...request.options.filter((option) => !isRefusal(option)),
  ];
}

const VERB: Record<string, string> = {
  allow_once: "Allow once",
  allow_always: "Always allow",
  reject_once: "Deny",
  reject_always: "Always deny",
};

const KEY: Record<string, string> = {
  allow_once: "y",
  allow_always: "a",
  reject_once: "n",
  reject_always: "N",
};

function waitLabel(openedAt: string, now: number): string {
  const opened = Date.parse(openedAt);
  if (!Number.isFinite(opened)) return "";
  const seconds = Math.max(0, Math.floor((now - opened) / 1_000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function subjectLabel(subject: Approval["subject"]): string {
  switch (subject) {
    case "command":
      return "Run a command";
    case "file_change":
      return "Change files";
    case "tool":
      return "Use a tool";
    case "plan_exit":
      return "Leave plan mode";
    default:
      return "Permission";
  }
}

/**
 * A raised card with a gold bar, the one place the app uses that much gold: something is waiting for
 * the owner. Title, body, then the choices. Rows are padded to `width`.
 */
function block(
  title: string,
  body: readonly string[],
  footer: readonly string[],
  options: DockOptions,
): string[] {
  const { styler, palette } = options;
  const width = Math.max(20, options.width);
  const bar = styler.fgHex(palette.warn, "▌");
  const row = (text: string): string => `${bar}${pad(` ${text}`, options, width - 1)}`;
  const foot = ["", ...footer.map((line) => `  ${line}`)];
  const head = [
    `${styler.fgHex(palette.warn, "⚠")} ${styler.bold(cleanText(title))}`,
    ...body.map((line) => `  ${line}`),
  ].slice(
    0,
    options.maxRows === undefined ? undefined : Math.max(1, options.maxRows - foot.length),
  );
  return [...head, ...foot].slice(-(options.maxRows ?? Infinity)).map(row);
}

function pad(text: string, options: DockOptions, width: number): string {
  return options.styler.noColor
    ? truncateText(text, width).padEnd(width)
    : band(options.styler, options.palette.raised, text, width);
}

/** The choices side by side, or under each other when that is what it takes to show every word. */
function choiceRows(
  choices: readonly RequestOption[],
  focusedIndex: number,
  width: number,
  allowKeys: boolean,
  { styler, palette }: DockOptions,
): string[] {
  const chips = choices.map((option, index) => {
    const label = cleanText(option.label) || VERB[option.kind] || option.kind;
    const chip = (text: string): string =>
      index === focusedIndex
        ? styler.bgHex(palette.accent, styler.bold(styler.fgHex(palette.onAccent, ` ${text} `)))
        : styler.bgHex(palette.raisedHigh, styler.fgHex(palette.text, ` ${text} `));
    const hasKey = allowKeys || option.kind.startsWith("reject");
    const key = styler.fgHex(palette.accent, (hasKey && KEY[option.kind]) || " ");
    return wrapText(label, width - 4).map((line, row) => `${row === 0 ? key : " "} ${chip(line)}`);
  });
  const together = chips.flat().join("  ");
  return chips.every((rows) => rows.length === 1) && visibleWidth(together) <= width
    ? [together]
    : chips.flat();
}

const DIFF_ROWS = 8;

/** The approval dock: what is asked, the detail, the diff, and one key per option. */
export function renderApprovalDock(request: RequestState, options: DockOptions): string[] {
  const body = request.request;
  if (body.kind !== "approval") return [];
  const { styler, palette } = options;
  const inner = Math.max(12, options.width - 6);
  const lines: string[] = [
    styler.dim(`${subjectLabel(body.subject)} · waiting ${waitLabel(body.openedAt, options.now)}`),
  ];

  const folder = options.folder ?? null;
  const { warnings, notes } = approvalFacts(body, folder);
  const rowsOf = (text: string) => wrapText(text, inner);
  lines.push(
    ...warnings.flatMap(rowsOf).map((line) => styler.fgHex(palette.warn, line)),
    ...notes.flatMap(rowsOf).map((line) => styler.fgHex(palette.text, line)),
  );

  const detail = cleanText(body.detail).trim();
  if (detail !== "") {
    const wrapped = wrapText(detail, inner);
    lines.push("", ...wrapped.slice(0, 10).map((line) => styler.fgHex(palette.text, line)));
    if (wrapped.length > 10) lines.push(styler.dim(`… ${wrapped.length - 10} more lines`));
  }
  if (body.diff !== undefined && body.diff !== "") {
    const diff = previewDiff(body.diff, DIFF_ROWS);
    lines.push("", ...diffLines(diff, { ...options.transcript, width: inner }, DIFF_ROWS));
  }

  const choices = dockChoices(body, folder);
  const focusedIndex = Math.max(0, Math.min(options.optionIndex ?? 0, choices.length - 1));
  const allowKeys = !needsDeliberateApproval(body, folder);
  const actions = choiceRows(choices, focusedIndex, inner, allowKeys, options);
  const hints = keyHints(styler, palette.accent, [
    { key: "←→", label: "choose" },
    { key: "enter", label: "confirm" },
    { key: "esc", label: "deny" },
  ]);
  return block(body.title, lines, [...actions, hints], options);
}

/** The question dock: one question at a time, numbered choices, the draft as the answer. */
export function renderQuestionDock(request: RequestState, options: DockOptions): string[] {
  const body = request.request;
  if (body.kind !== "question") return [];
  const { styler, palette } = options;
  const total = body.questions.length;
  const index = Math.max(0, Math.min(options.questionIndex, total - 1));
  const question = body.questions[index];
  if (question === undefined) return [];
  const inner = Math.max(12, options.width - 6);

  const lines: string[] = [
    styler.dim(
      `Question ${index + 1}/${total}${question.multiSelect ? " · choose any" : ""} · waiting ${waitLabel(body.openedAt, options.now)}`,
    ),
    "",
    ...wrapText(cleanText(question.prompt), inner),
  ];
  const isMessage = options.isDraftMessage === true;
  const typed = isMessage ? "" : options.draft.trim();
  // Typed words take the place of the choice where there can be only one answer.
  const picks =
    question.multiSelect || typed === "" ? (options.answers[question.id]?.picks ?? []) : [];
  question.choices.forEach((choice, position) => {
    const picked = picks.includes(choice);
    const mark = picked ? styler.fgHex(palette.ok, "●") : styler.fgHex(palette.dim, "○");
    const label = picked ? styler.bold(cleanText(choice)) : cleanText(choice);
    lines.push(
      `${styler.fgHex(palette.accent, `${position + 1})`)} ${mark} ${truncateText(label, inner - 6)}`,
    );
  });
  if (question.allowFreeText && !isMessage) {
    lines.push(
      `${styler.dim("answer:")} ${typed === "" ? styler.dim("type in the prompt below") : truncateText(typed, inner - 10)}`,
    );
  }
  if (isMessage) lines.push(styler.dim("Your message is not the answer: it was there first."));
  if (options.isMessageAside === true) {
    lines.push(styler.dim("Your message waits. It comes back when this is answered."));
  }
  const isLast = index + 1 === total;
  const footer = keyHints(
    styler,
    palette.accent,
    isMessage
      ? [
          { key: "[tab]", label: "answer first" },
          { key: "[enter]", label: "send the message" },
          { key: "[esc]", label: "skip" },
        ]
      : [
          { key: "[1-9]", label: "pick" },
          { key: "[enter]", label: isLast ? "send" : "next" },
          ...(total > 1 ? [{ key: "[tab]", label: "other question" }] : []),
          { key: "[esc]", label: "skip" },
        ],
  );
  return block(body.title, lines, [footer], options);
}

/** Picks the right dock for a request. */
export function renderDock(request: RequestState, options: DockOptions): string[] {
  return request.request.kind === "approval"
    ? renderApprovalDock(request, options)
    : renderQuestionDock(request, options);
}
