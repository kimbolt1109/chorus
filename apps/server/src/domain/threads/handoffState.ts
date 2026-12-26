import type { Attachment, Run, TurnItem } from "@chorus/core";

import { lastOfLine, oneLine } from "@/lib/oneLine.js";

import { changedPaths } from "./changedPaths.js";
import { repeatsInput } from "./userMessages.js";

/** The most the state of the work may take. The limits below leave room for every line's own words. */
export const STATE_CHAR_LIMIT = 1_000;
const REASON_LIMIT = 180;
const TODO_LIMIT = 200;
const COMMAND_LIMIT = 100;
const OUTPUT_LIMIT = 150;
const ATTACHMENTS_LIMIT = 120;

const HEADING =
  "State of the work, from Uriel's records. The files in the folder are the truth, not this list.";

/** Only a fork can have such a turn before its first message: one of the thread it came from. */
const AT_WORK =
  "The last turn had not finished yet in the thread this was forked from; its agent may still be changing files.";

type TodoList = Extract<TurnItem, { type: "todo_list" }>;
type Command = Extract<TurnItem, { type: "command" }>;

/** Reads what a fresh session cannot see in the messages, turn by turn, the newest turn first. */
export class HandoffState {
  private last: Run | null = null;
  private todos: TodoList | null = null;
  private failing: Command | null = null;
  private sawCommands = false;
  private readonly paths = new Set<string>();
  private readonly attached = new Set<string>();

  constructor(private readonly folder: string | null) {}

  /** `filesStand` is false for a turn whose file changes are not in this folder, or not any more. */
  read(run: Run, items: readonly TurnItem[], filesStand: boolean): void {
    this.last ??= run;
    this.noteAttachments(run, items);
    this.todos ??= items.findLast((item) => isOwn(item, "todo_list")) ?? null;
    if (!filesStand) return;
    this.noteCommands(items.filter((item) => isOwn(item, "command")));
    this.readFiles(items);
  }

  /** Only the files a turn changed; for turns too old for the rest to matter. */
  readFiles(items: readonly TurnItem[]): void {
    for (const item of items.toReversed()) {
      if (item.type !== "file_change") continue;
      if (item.status === "failed" || item.status === "declined") continue;
      for (const change of item.changes.toReversed()) {
        this.paths.add(change.movePath ?? change.path);
      }
    }
  }

  /** The state in at most STATE_CHAR_LIMIT characters, or null when there is nothing to say. */
  describe(): string | null {
    const lines = [this.ending(), this.openTodos(), this.failingCommand()];
    const attachments = this.attachments();
    const said = [HEADING, ...lines, attachments].filter((line) => line !== null);
    const room = STATE_CHAR_LIMIT - said.join("\n").length - 1;
    const files = changedPaths([...this.paths], this.folder, room);
    if (files === null && said.length === 1) return null;
    return [HEADING, ...lines, files, attachments].filter((line) => line !== null).join("\n");
  }

  private noteAttachments(run: Run, items: readonly TurnItem[]): void {
    const steered = items.flatMap((item): Attachment[] =>
      item.type === "user_message" && !repeatsInput(run, item) ? item.attachments : [],
    );
    for (const { name } of [...run.input.attachments, ...steered].toReversed()) {
      this.attached.add(oneLine(name, ATTACHMENTS_LIMIT / 2));
    }
  }

  /** The newest failure of the newest turn that ran commands, unless the same command passed since. */
  private noteCommands(commands: readonly Command[]): void {
    const ended = commands.filter(({ exitCode }) => exitCode !== undefined);
    if (this.sawCommands || ended.length === 0) return;
    this.sawCommands = true;
    const passed = new Set<string>();
    for (const command of ended.toReversed()) {
      if (command.exitCode === 0) passed.add(command.command);
      else if (!passed.has(command.command)) {
        this.failing = command;
        return;
      }
    }
  }

  private ending(): string | null {
    if (this.last === null || this.last.status === "completed") return null;
    const { status, failure } = this.last;
    if (status === "running" || status === "waiting") return AT_WORK;
    const reason = oneLine(failure?.message ?? "", REASON_LIMIT);
    return reason === ""
      ? "The last turn was stopped before it finished."
      : `The last turn ended early: ${reason}`;
  }

  private openTodos(): string | null {
    const open = (this.todos?.entries ?? []).filter(({ status }) => status !== "completed");
    return listed(
      "Open to-dos",
      open.map(({ text, status }) =>
        status === "in_progress" ? `${oneLine(text, 80)} (in progress)` : oneLine(text, 80),
      ),
      TODO_LIMIT,
    );
  }

  private failingCommand(): string | null {
    if (this.failing === null) return null;
    const { command, exitCode, outputPreview } = this.failing;
    const output = lastOfLine(outputPreview ?? "", OUTPUT_LIMIT);
    const what = `Last failing command (exit ${exitCode}): ${oneLine(command, COMMAND_LIMIT)}`;
    return output === "" ? what : `${what} -> ${output}`;
  }

  private attachments(): string | null {
    return listed("Files the owner attached", [...this.attached], ATTACHMENTS_LIMIT);
  }
}

function isOwn<T extends "todo_list" | "command">(
  item: TurnItem,
  type: T,
): item is Extract<TurnItem, { type: T }> {
  return item.type === type && item.parentItemId === undefined;
}

/** As many of the values as fit, and how many more there are. */
function listed(title: string, values: readonly string[], limit: number): string | null {
  if (values.length === 0) return null;
  const shown: string[] = [];
  let left = limit;
  for (const value of values) {
    if (value.length + 2 > left) break;
    shown.push(value);
    left -= value.length + 2;
  }
  const rest = values.length - shown.length;
  return `${title}: ${[...shown, ...(rest > 0 ? [`and ${rest} more`] : [])].join("; ")}`;
}
