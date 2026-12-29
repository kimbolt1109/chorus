import type { AdapterEvent, Failure } from "@chorus/core";

import { assistantContextTokens, ClaudeTokenLedger } from "./claudeUsage.js";
import { wireObject, wireString, type WireObject } from "./claudeWire.js";

export type ClaudeTerminal = Extract<AdapterEvent, { type: "turn.terminal" }>;

interface RunningTurn {
  contextTokens?: number;
  interrupt?: Promise<void>;
  resultTimer?: NodeJS.Timeout;
}

const INTERRUPT_RESULT_TIMEOUT_MS = 10_000;

/**
 * How many of the CLI's background tasks are agent work, which belongs to the turn. A workflow is
 * counted for the agents it runs.
 */
export function countBackgroundAgents(tasks: readonly unknown[]): number {
  return tasks.filter((task) => {
    const type = wireString(wireObject(task)?.task_type);
    return type === undefined || type.includes("agent") || type === "local_workflow";
  }).length;
}

export class ClaudeTurns {
  private readonly tokens = new ClaudeTokenLedger();
  private current: RunningTurn | undefined;
  private lastResult: { index?: number; id?: string } = {};

  constructor(
    private readonly emit: (event: AdapterEvent) => void,
    private readonly interruptResultTimeoutMs = INTERRUPT_RESULT_TIMEOUT_MS,
  ) {}

  get running(): boolean {
    return this.current !== undefined;
  }

  get interrupting(): boolean {
    return this.current?.interrupt !== undefined;
  }

  start(nativeTurnId?: string, unprompted?: boolean): void {
    this.current = {};
    this.emit({ type: "turn.started", nativeTurnId, ...(unprompted ? { unprompted } : {}) });
  }

  finish(terminal: ClaudeTerminal): void {
    if (this.current === undefined) return;
    clearTimeout(this.current.resultTimer);
    this.current = undefined;
    this.emit(terminal);
  }

  interrupt(
    request: () => Promise<unknown>,
    cancelApprovals: () => void,
    settleLocally: () => void,
  ): Promise<void> {
    const turn = this.current;
    if (turn === undefined) return Promise.resolve();
    turn.interrupt ??= (async () => {
      try {
        await request();
      } catch (error) {
        if (this.current === turn) settleLocally();
        throw error;
      }
      if (this.current !== turn) return;
      cancelApprovals();
      turn.resultTimer = setTimeout(() => {
        if (this.current === turn) settleLocally();
      }, this.interruptResultTimeoutMs);
    })();
    return turn.interrupt;
  }

  observeAssistant(frame: WireObject): void {
    if (
      this.current === undefined ||
      wireString(frame.parent_tool_use_id) !== undefined ||
      frame.is_api_error_message === true
    )
      return;
    const message = wireObject(frame.message);
    if (Array.isArray(message?.content) && message.model !== "<synthetic>") {
      this.current.contextTokens = assistantContextTokens(message.usage);
    }
  }

  result(
    frame: WireObject,
    model: string,
    failure: Failure | undefined,
  ): ClaudeTerminal | undefined {
    if (this.current === undefined) return undefined;
    const index = typeof frame.result_index === "number" ? frame.result_index : undefined;
    const id = wireString(frame.uuid);
    if (
      (index !== undefined && index === this.lastResult.index) ||
      (id !== undefined && id === this.lastResult.id)
    )
      return undefined;
    this.lastResult = { index, id };

    const interrupted =
      this.interrupting || wireString(frame.terminal_reason)?.startsWith("aborted_") === true;
    const tokens = this.tokens.read(frame, model, this.current.contextTokens);
    const fatal =
      !interrupted &&
      (failure?.class === "auth" ||
        failure?.code === "model_not_found" ||
        wireString(frame.startup_failure_reason) !== undefined);
    return {
      type: "turn.terminal",
      status: interrupted ? "interrupted" : failure === undefined ? "completed" : "failed",
      sessionReusable: !fatal,
      failure: interrupted ? undefined : failure,
      tokens,
    };
  }
}
