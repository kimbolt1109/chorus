import {
  ValidationError,
  type AdapterEvent,
  type RequestDecision,
  type RuntimeRequest,
} from "@chorus/core";

import { verdictFor, type RequestVerdict } from "./requestDecisions.js";

interface PendingRequest {
  request: RuntimeRequest;
  resolve: (verdict: RequestVerdict) => void;
  detachAbort: () => void;
}

/**
 * Approvals and questions the session is waiting on. Opening emits request.opened; every request
 * ends with exactly one request.resolved, either from respond() or from an abort.
 */
export class RequestRegistry {
  private readonly pending = new Map<string, PendingRequest>();
  private readonly emit: (event: AdapterEvent) => void;

  constructor(emit: (event: AdapterEvent) => void) {
    this.emit = emit;
  }

  /** Resolves with the user's verdict, or `cancelled` when `signal` aborts first. */
  open(request: RuntimeRequest, signal: AbortSignal): Promise<RequestVerdict> {
    if (signal.aborted) return Promise.resolve({ status: "cancelled" });
    return new Promise((resolve) => {
      const onAbort = (): void => this.settle(request.id, { status: "cancelled" }, "cancelled");
      signal.addEventListener("abort", onAbort, { once: true });
      this.pending.set(request.id, {
        request,
        resolve,
        detachAbort: () => signal.removeEventListener("abort", onAbort),
      });
      this.emit({ type: "request.opened", request });
    });
  }

  /** Throws ValidationError for an unknown or already-resolved request, or a decision that does not fit it. */
  respond(requestId: string, decision: RequestDecision): void {
    const entry = this.pending.get(requestId);
    if (entry === undefined) {
      throw new ValidationError(`request "${requestId}" is unknown or already resolved`);
    }
    const verdict = verdictFor(entry.request, decision);
    this.settle(requestId, verdict, "answered");
  }

  cancelAll(): void {
    for (const requestId of [...this.pending.keys()]) {
      this.settle(requestId, { status: "cancelled" }, "cancelled");
    }
  }

  private settle(
    requestId: string,
    verdict: RequestVerdict,
    outcome: "answered" | "cancelled",
  ): void {
    const entry = this.pending.get(requestId);
    if (entry === undefined) return;
    this.pending.delete(requestId);
    entry.detachAbort();
    this.emit({ type: "request.resolved", requestId, outcome });
    entry.resolve(verdict);
  }
}
