import { ProviderError, type AdapterEvent, type Failure } from "@chorus/core";

import type { ApprovalDesk } from "@/infrastructure/providers/acp/acpApprovals.js";
import type { AcpFlavor } from "@/infrastructure/providers/acp/acpFlavor.js";
import { PromptResultSchema } from "@/infrastructure/providers/acp/acpMessages.js";
import {
  SETTLE_FAILED,
  SETTLE_INTERRUPTED,
  failureForPromptError,
  finishEvents,
  planFinish,
  tokensFromResult,
  type TurnFinish,
} from "@/infrastructure/providers/acp/acpOutcome.js";
import { createActiveTurn, type ActiveTurn } from "@/infrastructure/providers/acp/acpTurn.js";
import type { AcpTimeouts } from "@/infrastructure/providers/acp/acpTimeouts.js";
import type { AdapterDeps } from "@/infrastructure/providers/adapterDeps.js";

export interface TurnRunnerOptions {
  profileId: string;
  deps: AdapterDeps;
  flavor: AcpFlavor;
  timeouts: AcpTimeouts;
  desk: ApprovalDesk;
  emit: (event: AdapterEvent) => void;
  sendCancel: () => void;
  /** The model the session runs now, for judging the reply. */
  currentModel: () => string | null;
  /** The folder the session works in. */
  cwd?: () => string | undefined;
  /** True while the session can take another turn. */
  isReady: () => boolean;
  /** The agent process is gone. */
  onTransportLost: () => void;
  /** The session cannot continue; it has been told why. */
  onSessionFailed: (summary: string, detail: string, status: "failed" | "interrupted") => void;
}

/** The one turn a session runs at a time: its events, interrupt and the ways it can end. */
export class TurnRunner {
  private turn: ActiveTurn | null = null;

  constructor(private readonly options: TurnRunnerOptions) {}

  get current(): ActiveTurn | null {
    return this.turn;
  }

  /** Opens a turn and announces it; the caller then sends the prompt, or ends the turn. */
  begin(): ActiveTurn {
    const { flavor, deps, timeouts, emit, desk } = this.options;
    const turn: ActiveTurn = createActiveTurn({
      emitItem: (item) => emit({ type: "item.updated", item }),
      newId: deps.newId,
      normalizeToolCall: (record) => flavor.normalizeToolCall(record),
      cwd: this.options.cwd?.(),
      usageEndsReply: flavor.repliesEndWithUsageUpdate,
      onIgnored: (kind) => deps.logger.debug("ignoring a session update", { kind }),
      idleMs: timeouts.idleMs,
      commandMs: timeouts.commandMs,
      isWaitingOnUser: () => desk.isWaiting,
      onHung: () => this.handleHung(turn),
    });
    this.turn = turn;
    emit({ type: "turn.started" });
    emit({ type: "session.updated", status: "running" });
    turn.guard.start();
    return turn;
  }

  /** Ends `turn` when the agent answers (or fails to answer) the session/prompt request. */
  follow(turn: ActiveTurn, prompt: Promise<unknown>): void {
    prompt.then(
      (result) => this.handleResult(turn, result),
      (error: unknown) => this.handleError(turn, error),
    );
  }

  /** Asks the agent to stop the running turn; it ends when the agent answers the prompt. */
  interrupt(): void {
    const turn = this.turn;
    if (turn === null || turn.interrupted) return;
    turn.interrupted = true;
    turn.ledger.markInterrupted();
    this.options.sendCancel();
    this.options.desk.cancelAll();
    turn.cancelTimer = setTimeout(
      () => this.handleCancelStuck(turn),
      this.options.timeouts.cancelGraceMs,
    );
    turn.cancelTimer.unref();
  }

  /** Ends a turn whose prompt was never sent: the user stopped it first. The session stays usable. */
  endBeforePrompt(turn: ActiveTurn): void {
    turn.interrupted = true;
    turn.ledger.markInterrupted();
    this.finish(turn, {
      outcome: { status: "interrupted" },
      settle: SETTLE_INTERRUPTED,
      reusable: true,
    });
  }

  /** Ends the running turn, if any, without the agent's answer: the session is going away. */
  abandon(how: { status: "interrupted" } | { status: "failed"; failure: Failure }): void {
    const turn = this.turn;
    if (turn === null) return;
    this.finish(turn, {
      outcome: how,
      settle: how.status === "interrupted" ? SETTLE_INTERRUPTED : SETTLE_FAILED,
      reusable: false,
    });
  }

  private finish(turn: ActiveTurn, finish: TurnFinish): void {
    if (this.turn !== turn) return;
    const { profileId, deps, desk, emit } = this.options;
    turn.guard.stop();
    if (turn.cancelTimer !== null) clearTimeout(turn.cancelTimer);
    desk.cancelAll();
    turn.ledger.settle(finish.settle);
    this.turn = null;
    for (const event of finishEvents(finish, { profileId, readAt: deps.clock() })) emit(event);
    if (finish.reusable && this.options.isReady()) {
      emit({ type: "session.updated", status: "ready" });
    }
  }

  private handleResult(turn: ActiveTurn, result: unknown): void {
    if (this.turn !== turn) return;
    const parsed = PromptResultSchema.safeParse(result);
    if (!parsed.success) {
      const message = "the agent answered session/prompt with an unreadable result";
      this.finish(turn, failed({ class: "provider_error", message, retryable: false }));
      return;
    }
    const { flavor, deps } = this.options;
    const reply = flavor.classifyReply({
      text: turn.ledger.replyText(),
      stopReason: parsed.data.stopReason,
      toolCallCount: turn.ledger.toolCallCount(),
      model: this.options.currentModel(),
      now: deps.clock(),
    });
    const plan = planFinish(parsed.data, { interrupted: turn.interrupted, reply });
    this.finish(turn, {
      ...plan,
      reusable: true,
      tokens: tokensFromResult(parsed.data, turn.ledger.usage),
    });
  }

  private handleError(turn: ActiveTurn, error: unknown): void {
    if (error instanceof ProviderError && error.failure.class === "transport_error") {
      this.options.onTransportLost();
      return;
    }
    this.finish(turn, failed(failureForPromptError(error)));
  }

  private handleHung(turn: ActiveTurn): void {
    if (this.turn !== turn) return;
    this.options.sendCancel();
    const seconds = Math.round(this.options.timeouts.idleMs / 1000);
    this.options.onSessionFailed(
      "the agent stopped answering",
      `no update for ${seconds} s`,
      "failed",
    );
  }

  private handleCancelStuck(turn: ActiveTurn): void {
    if (this.turn !== turn) return;
    this.options.onSessionFailed(
      "the agent did not answer session/cancel",
      "interrupt timed out",
      "interrupted",
    );
  }
}

function failed(failure: Failure): TurnFinish {
  return {
    outcome: { status: "failed", failure },
    settle: SETTLE_FAILED,
    reusable: true,
  };
}
