import {
  ValidationError,
  type AdapterEvent,
  type RequestDecision,
  type RequestOption,
} from "@chorus/core";

import type { PermissionRequestParams } from "@/infrastructure/providers/acp/acpMessages.js";
import {
  CANCELLED_OUTCOME,
  buildApproval,
  outcomeForDecision,
  type PermissionOutcome,
} from "@/infrastructure/providers/acp/acpPermissions.js";
import type { ToolCallFacts } from "@/infrastructure/providers/acp/acpToolCalls.js";

export interface ApprovalDeskOptions {
  emit: (event: AdapterEvent) => void;
  newId: () => string;
  clock: () => string;
  /** The session's folder. */
  cwd?: () => string | undefined;
}

interface OpenApproval {
  options: RequestOption[];
  resolve: (outcome: PermissionOutcome) => void;
}

/**
 * The approvals one session has open. Each agent request becomes a `request.opened` and ends
 * with exactly one `request.resolved`, whether the user answered or a cancel got there first.
 */
export class ApprovalDesk {
  private readonly open = new Map<string, OpenApproval>();
  private readonly resolved = new Set<string>();

  constructor(private readonly options: ApprovalDeskOptions) {}

  get isWaiting(): boolean {
    return this.open.size > 0;
  }

  /** Publishes the request; the promise settles with the answer to send back to the agent. */
  ask(
    params: PermissionRequestParams,
    options: RequestOption[],
    facts: ToolCallFacts,
  ): Promise<PermissionOutcome> {
    const request = buildApproval(params, options, facts, {
      requestId: this.options.newId(),
      openedAt: this.options.clock(),
      sessionCwd: this.options.cwd?.(),
    });
    return new Promise<PermissionOutcome>((resolve) => {
      this.open.set(request.id, { options, resolve });
      this.options.emit({ type: "request.opened", request });
    });
  }

  /** Throws ValidationError for an unknown, already resolved or unsuitable answer. */
  answer(requestId: string, decision: RequestDecision): void {
    const entry = this.open.get(requestId);
    if (entry === undefined) {
      const why = this.resolved.has(requestId) ? "was already resolved" : "is not open";
      throw new ValidationError(`request "${requestId}" ${why}`);
    }
    this.settle(requestId, outcomeForDecision(decision, entry.options), "answered");
  }

  /** Answers every open request with the cancelled outcome (interrupt, close, crash). */
  cancelAll(): void {
    for (const requestId of [...this.open.keys()]) {
      this.settle(requestId, CANCELLED_OUTCOME, "cancelled");
    }
  }

  private settle(
    requestId: string,
    outcome: PermissionOutcome,
    as: "answered" | "cancelled",
  ): void {
    const entry = this.open.get(requestId);
    if (entry === undefined) return;
    this.open.delete(requestId);
    this.resolved.add(requestId);
    entry.resolve(outcome);
    this.options.emit({ type: "request.resolved", requestId, outcome: as });
  }
}
