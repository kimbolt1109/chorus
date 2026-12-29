import { ValidationError, type AdapterEvent, type RequestDecision } from "@chorus/core";

import { JsonRpcError } from "@/infrastructure/process/jsonRpcPeer.js";
import type { AdapterDeps } from "@/infrastructure/providers/adapterDeps.js";

import {
  askedByHelper,
  mapRequest,
  type CodexRequest,
  type RequestContext,
} from "./codexRequests.js";

export type RpcId = string | number;

interface PendingRequest {
  nativeId: RpcId;
  mapping: CodexRequest;
  resolve: (reply: unknown) => void;
  reject: (error: JsonRpcError) => void;
}

/** What one turn of Codex, the session's own or a subagent's, waits for the owner to answer. */
export class CodexOpenRequests {
  private readonly pending = new Map<string, PendingRequest>();

  constructor(
    private readonly deps: Pick<AdapterDeps, "newId" | "clock">,
    private readonly emit: (event: AdapterEvent) => void,
    private readonly isHelper = false,
  ) {}

  /** Shows the request, and resolves with the reply for Codex. Throws for one it cannot show. */
  ask(
    method: string,
    params: Record<string, unknown>,
    nativeId: RpcId,
    context: RequestContext,
  ): Promise<unknown> {
    const id = this.deps.newId();
    const mapping = mapRequest(method, params, { id, openedAt: this.deps.clock() }, context);
    if (mapping === undefined)
      throw new JsonRpcError(-32601, "Uriel does not handle this Codex server request.");
    return new Promise((resolve, reject) => {
      this.pending.set(id, { nativeId, mapping, resolve, reject });
      const request = this.isHelper ? askedByHelper(mapping.request) : mapping.request;
      this.emit({ type: "request.opened", request });
    });
  }

  has(requestId: string): boolean {
    return this.pending.has(requestId);
  }

  answer(requestId: string, decision: RequestDecision): void {
    const pending = this.pending.get(requestId);
    if (pending === undefined) throw new ValidationError("Codex request is not open");
    const reply = pending.mapping.reply(decision);
    this.pending.delete(requestId);
    pending.resolve(reply);
    this.emit({ type: "request.resolved", requestId, outcome: "answered" });
  }

  /** Codex no longer waits for this one. */
  drop(nativeId: RpcId): void {
    for (const [id, pending] of this.pending)
      if (pending.nativeId === nativeId) this.cancel(id, pending);
  }

  cancelAll(): void {
    for (const [id, pending] of this.pending) this.cancel(id, pending);
  }

  private cancel(requestId: string, pending: PendingRequest): void {
    this.pending.delete(requestId);
    pending.reject(new JsonRpcError(-32800, "Codex request was cancelled"));
    this.emit({ type: "request.resolved", requestId, outcome: "cancelled" });
  }
}
