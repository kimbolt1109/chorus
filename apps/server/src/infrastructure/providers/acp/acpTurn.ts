import type { ItemStatus, TurnItem } from "@chorus/core";

import {
  finishedRecord,
  isFinished,
  withKnownTool,
  withLateUpdate,
} from "@/infrastructure/providers/acp/acpLateUpdates.js";
import {
  ContentChunkSchema,
  PlanUpdateSchema,
  ToolCallRecordSchema,
  UsageUpdateSchema,
  type ToolCallRecord,
} from "@/infrastructure/providers/acp/acpMessages.js";
import {
  mergeToolCall,
  toolCallItem,
  type ToolCallFacts,
} from "@/infrastructure/providers/acp/acpToolCalls.js";

export interface LedgerOptions {
  emit: (item: TurnItem) => void;
  newId: () => string;
  normalizeToolCall: (record: ToolCallRecord) => ToolCallFacts;
  /** The session's folder; paths inside it are shown relative to it. */
  cwd?: string | undefined;
  /** A `usage_update` marks the end of one model reply. */
  usageEndsReply: boolean;
  /** Called with the kinds of updates the ledger does not use. */
  onIgnored: (kind: string) => void;
}

export interface PlanEntry {
  text: string;
  status: "pending" | "in_progress" | "completed";
}

export interface SettleStatus {
  /** Status for tool calls and plans that never finished. */
  open: ItemStatus;
  /** Status for a message or reasoning block that was still streaming. */
  text: ItemStatus;
}

interface TextRun {
  id: string;
  text: string;
}

type TextItem = Extract<TurnItem, { type: "assistant_message" | "reasoning" }>;
const OPEN_TOOL_STATUSES: ReadonlySet<ItemStatus> = new Set(["pending", "running"]);

/**
 * Turns the session/update stream of one turn into whole-entity item snapshots: consecutive
 * message chunks grow one assistant message, a tool call or thought closes it, and every
 * change emits the item's full state.
 */
export class TurnLedger {
  private readonly latest = new Map<string, TurnItem>();
  private readonly tools = new Map<string, ToolCallRecord>();
  /** Calls whose record no longer holds their input and output. */
  private readonly trimmed = new Set<string>();
  private message: TextRun | null = null;
  private thought: TextRun | null = null;
  private planId: string | null = null;
  private readonly reply: string[] = [];
  private toolCalls = 0;
  private interrupted = false;
  /** The latest context-window figures from `usage_update`. */
  usage: { used: number; size: number } | null = null;

  constructor(private readonly options: LedgerOptions) {}

  /** Applies one `session/update` payload of the turn. */
  applyUpdate(update: { sessionUpdate: string; [key: string]: unknown }): void {
    switch (update.sessionUpdate) {
      case "agent_message_chunk": {
        const text = chunkText(update);
        if (text !== null) this.appendMessage(text);
        break;
      }
      case "agent_thought_chunk": {
        const text = chunkText(update);
        if (text !== null) this.appendThought(text);
        break;
      }
      case "tool_call":
      case "tool_call_update": {
        const record = ToolCallRecordSchema.safeParse(update);
        if (record.success) this.upsertToolCall(record.data);
        break;
      }
      case "plan": {
        const plan = PlanUpdateSchema.safeParse(update);
        if (plan.success) this.setPlan(planEntries(plan.data.entries));
        break;
      }
      case "usage_update": {
        const usage = UsageUpdateSchema.safeParse(update);
        if (usage.success) this.usage = { used: usage.data.used, size: usage.data.size };
        if (this.options.usageEndsReply) this.endReply();
        break;
      }
      default:
        this.options.onIgnored(update.sessionUpdate);
    }
  }

  appendMessage(text: string): void {
    this.closeThought();
    this.message = this.message ?? { id: this.options.newId(), text: "" };
    this.message.text += text;
    this.reply.push(text);
    this.publishText("assistant_message", this.message, true, "running");
  }

  appendThought(text: string): void {
    this.closeMessage();
    this.thought = this.thought ?? { id: this.options.newId(), text: "" };
    this.thought.text += text;
    this.publishText("reasoning", this.thought, true, "running");
  }

  upsertToolCall(update: ToolCallRecord): void {
    this.closeMessage();
    this.closeThought();
    const { toolCallId: id } = update;
    const known = this.tools.get(id);
    if (known === undefined) this.toolCalls += 1;
    const record = mergeToolCall(known, update);
    const published = this.trimmed.has(id) ? this.latest.get(id) : undefined;
    const facts = withKnownTool(this.options.normalizeToolCall(record), published);
    const item = toolCallItem(record, facts, this.options.cwd);
    if (isFinished(record)) this.trimmed.add(id);
    this.tools.set(id, this.trimmed.has(id) ? finishedRecord(record) : record);
    this.publish(
      published === undefined
        ? item
        : withLateUpdate(published, item, {
            status: record.status !== known?.status || facts.exitCode !== undefined,
            input: update.rawInput !== undefined,
          }),
    );
  }

  setPlan(entries: PlanEntry[]): void {
    this.planId = this.planId ?? this.options.newId();
    this.publish({ id: this.planId, status: "completed", type: "todo_list", entries });
  }

  /** After this, a reply that ends is recorded as cut short rather than completed. */
  markInterrupted(): void {
    this.interrupted = true;
  }

  /** Ends the current message and reasoning block (a model reply ended). */
  endReply(): void {
    const status = this.interrupted ? "interrupted" : "completed";
    this.closeMessage(status);
    this.closeThought(status);
  }

  replyText(): string {
    return this.reply.join("");
  }

  toolCallCount(): number {
    return this.toolCalls;
  }

  hasOpenToolCall(): boolean {
    for (const item of this.latest.values()) {
      if (this.isTool(item) && OPEN_TOOL_STATUSES.has(item.status)) return true;
    }
    return false;
  }

  /** Finishes everything still open; call once, right before the turn's terminal event. */
  settle(status: SettleStatus): void {
    this.closeMessage(status.text);
    this.closeThought(status.text);
    for (const item of [...this.latest.values()]) {
      if (this.isTool(item) && OPEN_TOOL_STATUSES.has(item.status)) {
        this.publish({ ...item, status: status.open });
      }
    }
  }

  private isTool(item: TurnItem): boolean {
    return this.tools.has(item.id);
  }

  private closeMessage(status: ItemStatus = "completed"): void {
    if (this.message === null) return;
    this.publishText("assistant_message", this.message, false, status);
    this.message = null;
  }

  private closeThought(status: ItemStatus = "completed"): void {
    if (this.thought === null) return;
    this.publishText("reasoning", this.thought, false, status);
    this.thought = null;
  }

  private publishText(
    type: TextItem["type"],
    run: TextRun,
    streaming: boolean,
    status: ItemStatus,
  ): void {
    this.publish({ id: run.id, type, status, text: run.text, streaming });
  }

  private publish(item: TurnItem): void {
    this.latest.set(item.id, item);
    this.options.emit(item);
  }
}

function chunkText(update: unknown): string | null {
  const chunk = ContentChunkSchema.safeParse(update);
  if (!chunk.success || chunk.data.content.type !== "text") return null;
  return chunk.data.content.text ?? null;
}

function planEntries(
  entries: ReadonlyArray<{ content: string; status?: string | undefined }>,
): PlanEntry[] {
  return entries.map((entry) => ({
    text: entry.content,
    status:
      entry.status === "completed" || entry.status === "in_progress" ? entry.status : "pending",
  }));
}

export interface IdleGuardOptions {
  /** No update for this long, with nothing open, fails the turn. */
  idleMs: number;
  /** No update for this long fails the turn even while a command is running. */
  commandMs: number;
  isWaitingOnUser: () => boolean;
  isCommandRunning: () => boolean;
  onHung: () => void;
}

/** Detects a prompt the agent stopped answering (research section 13, item 24). */
export class IdleGuard {
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;

  constructor(private readonly options: IdleGuardOptions) {}

  start(): void {
    this.touch();
  }

  /** Call on every update, request and response from the agent. */
  touch(): void {
    if (this.stopped) return;
    this.clear();
    this.arm(this.options.idleMs, false);
  }

  stop(): void {
    this.stopped = true;
    this.clear();
  }

  private arm(ms: number, extended: boolean): void {
    this.timer = setTimeout(() => this.expire(extended), ms);
    this.timer.unref();
  }

  private expire(extended: boolean): void {
    if (this.stopped) return;
    if (this.options.isWaitingOnUser()) {
      this.arm(this.options.idleMs, false);
      return;
    }
    if (
      this.options.isCommandRunning() &&
      !extended &&
      this.options.commandMs > this.options.idleMs
    ) {
      this.arm(this.options.commandMs - this.options.idleMs, true);
      return;
    }
    this.stopped = true;
    this.options.onHung();
  }

  private clear(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }
}

/** The parts of one running turn: its ledger, its hang detector and its interrupt state. */
export interface ActiveTurn {
  ledger: TurnLedger;
  guard: IdleGuard;
  interrupted: boolean;
  cancelTimer: NodeJS.Timeout | null;
}

export interface ActiveTurnOptions extends Pick<
  LedgerOptions,
  "newId" | "normalizeToolCall" | "cwd" | "usageEndsReply" | "onIgnored"
> {
  emitItem: (item: TurnItem) => void;
  idleMs: number;
  commandMs: number;
  isWaitingOnUser: () => boolean;
  onHung: () => void;
}

export function createActiveTurn(options: ActiveTurnOptions): ActiveTurn {
  const ledger = new TurnLedger({
    emit: options.emitItem,
    newId: options.newId,
    normalizeToolCall: options.normalizeToolCall,
    cwd: options.cwd,
    usageEndsReply: options.usageEndsReply,
    onIgnored: options.onIgnored,
  });
  const guard = new IdleGuard({
    idleMs: options.idleMs,
    commandMs: options.commandMs,
    isWaitingOnUser: options.isWaitingOnUser,
    isCommandRunning: () => ledger.hasOpenToolCall(),
    onHung: options.onHung,
  });
  return { ledger, guard, interrupted: false, cancelTimer: null };
}
