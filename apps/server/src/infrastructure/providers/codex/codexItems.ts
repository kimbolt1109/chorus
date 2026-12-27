import type { AdapterEvent, ItemStatus, TurnItem } from "@chorus/core";
import { z } from "zod";

import { compactionNotice } from "@/infrastructure/providers/compactionNotice.js";
import { unwrapShellCommand } from "@/infrastructure/providers/shellCommand.js";
import { extendedEnd, previewEnd, PREVIEW_MAX } from "@/infrastructure/providers/toolPreviews.js";

import { patchChanges } from "./codexPatch.js";
import { codexToolItem } from "./codexToolItem.js";

type TextItem = Extract<TurnItem, { type: "assistant_message" | "reasoning" | "todo_list" }>;

// ThreadItem is an open tagged union. Only fields used by Chorus are interpreted.
const itemFrame = z.looseObject({
  id: z.string().min(1),
  type: z.string(),
  status: z.string().optional(),
});
const deltaFrame = z.object({ itemId: z.string().min(1), delta: z.string() });
const planSteps = z.array(z.object({ step: z.string(), status: z.string() }));

function string(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/** What a command is called when Codex says nothing about it. */
export const UNNAMED_COMMAND = "Codex command";

/**
 * The whole command. Codex's `actions` are a short form for display that can leave out what
 * follows a pipe, so they are used only when it sends no command. Undefined without either.
 */
export function commandText(command: unknown, actions: unknown): string | undefined {
  const text = string(command);
  if (text) return unwrapShellCommand(text);
  const parsed = z.array(z.object({ command: z.string() })).safeParse(actions);
  return parsed.data?.map(({ command }) => command).join("\n") || undefined;
}

function statusOf(status: string | undefined, completed: boolean): ItemStatus {
  if (status === "failed" || status === "declined" || status === "interrupted") return status;
  return completed || status === "completed" ? "completed" : "running";
}

function textItem(id: string, type: TextItem["type"], text: string, status: ItemStatus): TextItem {
  return type === "todo_list"
    ? {
        id,
        type,
        status,
        entries:
          text === ""
            ? []
            : [{ text, status: status === "completed" ? "completed" : "in_progress" }],
      }
    : { id, type, status, text, streaming: status === "running" };
}

export function itemSnapshot(
  raw: unknown,
  completed: boolean,
  previous?: TurnItem,
  accumulatedOutput?: CommandOutput,
  cwd?: string,
): TurnItem | undefined {
  const { data: item } = itemFrame.safeParse(raw);
  if (item === undefined) return undefined;
  const { id } = item;
  const status = statusOf(item.status, completed);
  switch (item.type) {
    case "userMessage": {
      const content = z
        .array(z.object({ type: z.string(), text: z.string().optional() }))
        .safeParse(item.content).data;
      if (content === undefined) return undefined;
      return {
        id,
        type: "user_message",
        status: "completed",
        text: content
          .filter(({ type }) => type === "text")
          .map(({ text }) => text ?? "")
          .join("\n"),
        attachments: [],
      };
    }
    case "agentMessage":
      return textItem(
        id,
        "assistant_message",
        string(item.text) || (previous?.type === "assistant_message" ? previous.text : ""),
        status,
      );
    case "reasoning": {
      const summary = z.array(z.string()).safeParse(item.summary).data?.join("\n\n");
      const content = z.array(z.string()).safeParse(item.content).data?.join("\n\n");
      return textItem(
        id,
        "reasoning",
        summary || content || (previous?.type === "reasoning" ? previous.text : ""),
        status,
      );
    }
    case "plan":
      return textItem(
        id,
        "todo_list",
        string(item.text) ||
          (previous?.type === "todo_list" ? (previous.entries[0]?.text ?? "") : ""),
        status,
      );
    case "commandExecution": {
      const command = previous?.type === "command" ? previous : undefined;
      const output = commandOutput(string(item.aggregatedOutput), accumulatedOutput);
      return {
        id,
        type: "command",
        status,
        command:
          commandText(item.command, item.commandActions) ?? command?.command ?? UNNAMED_COMMAND,
        cwd: string(item.cwd) ?? command?.cwd,
        exitCode: z.number().int().safeParse(item.exitCode).data ?? command?.exitCode,
        outputPreview: output?.tail ?? command?.outputPreview,
        outputTruncated:
          output === undefined ? (command?.outputTruncated ?? false) : output.length > PREVIEW_MAX,
      };
    }
    case "fileChange": {
      const changes =
        patchChanges(item.changes) ??
        (previous?.type === "file_change" ? previous.changes : undefined);
      return changes === undefined ? undefined : { id, type: "file_change", status, changes };
    }
    default:
      return codexToolItem(item, status, cwd);
  }
}

/** A command's output so far: its full length, and only the end that a preview shows. */
interface CommandOutput {
  tail: string;
  length: number;
}

function commandOutput(
  aggregate: string | undefined,
  accumulated: CommandOutput | undefined,
): CommandOutput | undefined {
  return aggregate !== undefined && aggregate.length >= (accumulated?.length ?? 0)
    ? { tail: previewEnd(aggregate), length: aggregate.length }
    : accumulated;
}

export class CodexItems {
  private readonly items = new Map<string, TurnItem>();
  private readonly output = new Map<string, CommandOutput>();
  private todoId?: string;
  private stopExpected = false;
  private readonly watchers = new Set<() => void>();

  constructor(
    private readonly emit: (event: AdapterEvent) => void,
    private readonly newId: () => string,
    private readonly cwd?: string,
  ) {}

  get(id: string): TurnItem | undefined {
    return this.items.get(id);
  }

  /** The commands that Codex has not reported the end of. */
  runningCommands(): string[] {
    return [...this.items.keys()].filter((id) => this.isRunning(id));
  }

  isRunning(id: string): boolean {
    const item = this.items.get(id);
    return item?.type === "command" && (item.status === "running" || item.status === "pending");
  }

  commandOf(id: string): string {
    const item = this.items.get(id);
    return item?.type === "command" ? item.command : UNNAMED_COMMAND;
  }

  /** While this holds, a command that fails was stopped: Codex reports both in the same way. */
  expectStop(isExpected: boolean): void {
    this.stopExpected = isExpected;
  }

  /** The command ended with the session that ran it. */
  interrupt(id: string): void {
    const item = this.items.get(id);
    if (item !== undefined) this.put({ ...item, status: "interrupted" });
  }

  /** Resolves when none of these commands runs any more, or when the time is up. */
  async untilEnded(ids: readonly string[], timeoutMs: number): Promise<void> {
    if (!ids.some((id) => this.isRunning(id))) return;
    await new Promise<void>((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        this.watchers.delete(look);
        resolve();
      };
      const look = (): void => {
        if (!ids.some((id) => this.isRunning(id))) done();
      };
      const timer = setTimeout(done, timeoutMs);
      timer.unref();
      this.watchers.add(look);
    });
  }

  update(method: string, params: Record<string, unknown>): boolean {
    switch (method) {
      case "item/started":
      case "item/updated":
      case "item/completed": {
        const raw = itemFrame.safeParse(params.item).data;
        if (raw === undefined) return false;
        const { id } = raw;
        if (raw.type === "contextCompaction") {
          if (method === "item/completed") this.put(compactionNotice(id));
          return true;
        }
        if (raw.type === "commandExecution") {
          const output = commandOutput(string(raw.aggregatedOutput), this.output.get(id));
          if (output !== undefined) this.output.set(id, output);
        }
        const item = itemSnapshot(
          raw,
          method === "item/completed",
          this.items.get(id),
          this.output.get(id),
          this.cwd,
        );
        if (item === undefined) return false;
        this.put(
          this.stopExpected && item.type === "command" && item.status === "failed"
            ? { ...item, status: "interrupted", exitCode: undefined }
            : item,
        );
        return true;
      }
      case "item/agentMessage/delta":
        return this.textDelta(params, "assistant_message");
      case "item/reasoning/summaryTextDelta":
      case "item/reasoning/textDelta":
        return this.textDelta(params, "reasoning");
      case "item/plan/delta":
        return this.textDelta(params, "todo_list");
      case "item/commandExecution/outputDelta":
        return this.outputDelta(params, true);
      case "item/fileChange/outputDelta":
        return this.outputDelta(params, false);
      case "item/fileChange/patchUpdated": {
        const id = string(params.itemId);
        const changes = patchChanges(params.changes);
        if (id === undefined || changes === undefined) return false;
        this.put({
          id,
          type: "file_change",
          changes,
          status: this.items.get(id)?.status ?? "running",
        });
        return true;
      }
      case "turn/plan/updated": {
        const plan = planSteps.safeParse(params.plan).data;
        if (plan === undefined) return false;
        this.todoId ??= this.newId();
        const entries = plan.map(({ step, status }) => ({
          text: step,
          status:
            status === "completed"
              ? ("completed" as const)
              : status === "inProgress"
                ? ("in_progress" as const)
                : ("pending" as const),
        }));
        this.put({
          id: this.todoId,
          type: "todo_list",
          entries,
          status: entries.every(({ status }) => status === "completed") ? "completed" : "running",
        });
        return true;
      }
      default:
        return false;
    }
  }

  notice(text: string): void {
    this.put({ id: this.newId(), type: "notice", status: "completed", level: "warning", text });
  }

  /** Ends what is still open, apart from the commands that go on in the background. */
  settle(
    status: "completed" | "failed" | "interrupted",
    background: ReadonlySet<string> = new Set(),
  ): void {
    for (const item of this.items.values()) {
      if (item.status !== "running" && item.status !== "pending") continue;
      if (background.has(item.id)) continue;
      this.put(
        item.type === "assistant_message" || item.type === "reasoning"
          ? { ...item, status, streaming: false }
          : { ...item, status },
      );
    }
  }

  private put(item: TurnItem): void {
    this.items.set(item.id, item);
    this.emit({ type: "item.updated", item });
    for (const look of [...this.watchers]) look();
  }

  private textDelta(params: unknown, type: TextItem["type"]): boolean {
    const { data } = deltaFrame.safeParse(params);
    if (data === undefined) return false;
    const item = this.items.get(data.itemId);
    if (item !== undefined && item.status !== "running" && item.status !== "pending") return true;
    let previous = "";
    if (item?.type === "assistant_message" || item?.type === "reasoning") previous = item.text;
    if (item?.type === "todo_list") previous = item.entries[0]?.text ?? "";
    const text = previous + data.delta;
    this.put(textItem(data.itemId, type, text, "running"));
    return true;
  }

  /** Takes in what a command wrote without showing it yet. */
  keepOutput(params: unknown): void {
    const { data } = deltaFrame.safeParse(params);
    if (data !== undefined) this.addOutput(data.itemId, data.delta);
  }

  private addOutput(id: string, delta: string): CommandOutput {
    const previous = this.output.get(id);
    const length = (previous?.length ?? 0) + delta.length;
    const output = { tail: extendedEnd(previous?.tail ?? "", delta), length };
    this.output.set(id, output);
    return output;
  }

  private outputDelta(params: unknown, isCommand: boolean): boolean {
    const { data } = deltaFrame.safeParse(params);
    if (data === undefined) return false;
    const { itemId: id, delta } = data;
    this.emit({ type: "output.delta", itemId: id, text: delta });
    if (!isCommand) return true;
    const { tail, length } = this.addOutput(id, delta);
    const item = this.items.get(id);
    if (item?.type === "command") {
      this.put({ ...item, outputPreview: tail, outputTruncated: length > PREVIEW_MAX });
    }
    return true;
  }
}
