import { ConflictError, type AdapterEvent, type Failure, type PermissionMode } from "@chorus/core";

import { ItemLedger } from "./itemLedger.js";
import type { RequestRegistry } from "./requestRegistry.js";
import type { ReplayStep } from "./scenarios.js";
import type { Scheduler } from "./scheduler.js";
import type { StepContext } from "./stepContext.js";
import { runStep } from "./stepRunner.js";

export interface ReplayTurnOptions {
  profileId: string;
  steps: readonly ReplayStep[];
  mode: PermissionMode;
  cwd: string;
  scheduler: Scheduler;
  requests: RequestRegistry;
  remembered: Set<string>;
  newId: () => string;
  clock: () => string;
  emit: (event: AdapterEvent) => void;
  /** Called right after turn.terminal, so the session can accept its next turn at once. */
  onFinished: () => void;
}

type TurnEnd =
  { status: "completed" } | { status: "interrupted" } | { status: "failed"; failure: Failure };

/** One scripted turn: plays its steps in order, then ends with exactly one turn.terminal. */
export class ReplayTurn {
  private readonly controller = new AbortController();
  private readonly queue: ReplayStep[];
  private readonly ledger: ItemLedger;
  private readonly ctx: StepContext;
  private readonly options: ReplayTurnOptions;
  private accepting = true;
  private interrupting = false;
  private finished: Promise<void> = Promise.resolve();

  constructor(options: ReplayTurnOptions) {
    this.options = options;
    this.queue = [...options.steps];
    this.ledger = new ItemLedger(options.emit);
    this.ctx = {
      profileId: options.profileId,
      signal: this.controller.signal,
      cwd: options.cwd,
      mode: options.mode,
      scheduler: options.scheduler,
      requests: options.requests,
      remembered: options.remembered,
      ledger: this.ledger,
      emit: options.emit,
      newId: options.newId,
      clock: options.clock,
    };
  }

  start(): void {
    this.finished = this.play();
  }

  /** Queues a text reply that plays after the steps already scheduled. */
  steer(text: string): void {
    if (this.interrupting) throw new ConflictError("turn is being interrupted");
    if (!this.accepting) {
      throw new ConflictError("the turn is ending and cannot take steering input");
    }
    this.queue.push({ type: "text", text: `Noted, I will take this into account: ${text}` });
  }

  /** Aborts the turn and resolves once its turn.terminal has been emitted. */
  interrupt(): Promise<void> {
    this.interrupting = true;
    this.controller.abort();
    return this.finished;
  }

  private async play(): Promise<void> {
    let end: TurnEnd;
    try {
      end = await this.playSteps();
    } catch (error) {
      end = { status: "failed", failure: unexpectedFailure(error) };
    }
    this.finish(end);
  }

  private async playSteps(): Promise<TurnEnd> {
    while (!this.controller.signal.aborted) {
      const step = this.queue.shift();
      if (step === undefined) break;
      const outcome = await runStep(step, this.ctx);
      if (outcome.kind === "failed") return { status: "failed", failure: outcome.failure };
      if (outcome.kind === "stopped") break;
    }
    this.accepting = false;
    return this.controller.signal.aborted ? { status: "interrupted" } : { status: "completed" };
  }

  private finish(end: TurnEnd): void {
    this.accepting = false;
    this.ctx.requests.cancelAll();
    this.ledger.settleOpen(end.status === "failed" ? "failed" : "interrupted");
    this.options.emit(
      end.status === "failed"
        ? { type: "turn.terminal", status: "failed", failure: end.failure, sessionReusable: true }
        : { type: "turn.terminal", status: end.status, sessionReusable: true },
    );
    this.options.onFinished();
  }
}

function unexpectedFailure(error: unknown): Failure {
  const detail = error instanceof Error ? error.message : String(error);
  return {
    class: "unknown",
    message: `Replay turn failed unexpectedly: ${detail}`.slice(0, 4096),
    retryable: false,
  };
}
