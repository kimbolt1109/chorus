import {
  ValidationError,
  type AdapterEvent,
  type Effort,
  type Failure,
  type RequestDecision,
  type TokenUsage,
} from "@chorus/core";
import { z } from "zod";

import type { AdapterDeps } from "@/infrastructure/providers/adapterDeps.js";
import { LifeSigns } from "@/infrastructure/providers/lifeSigns.js";

import { codexFailure } from "./codexFailure.js";
import { CodexItems } from "./codexItems.js";
import { CodexOpenRequests, type RpcId } from "./codexOpenRequests.js";
import type { RequestContext } from "./codexRequests.js";
import { turnTokens } from "./codexUsage.js";

export type TerminalStatus = "completed" | "interrupted" | "failed";

const userMessage = z.object({
  id: z.string(),
  type: z.literal("userMessage"),
  clientId: z.string().nullish(),
  content: z.array(z.object({ type: z.string(), text: z.string().optional() })).optional(),
});

export class CodexTurn {
  id?: string;
  started = false;
  finalizing = false;
  interrupted?: Promise<void>;
  /** Stop waits for the programs of this turn's commands to end. */
  stopping = false;
  tokens?: TokenUsage;
  failure?: Failure;
  private buffered?: Array<(accepted: boolean) => void> = [];
  private interruptTimer?: NodeJS.Timeout;
  private resolveAccepted!: (id: string | undefined) => void;
  readonly accepted = new Promise<string | undefined>((resolve) => {
    this.resolveAccepted = resolve;
  });
  readonly items: CodexItems;
  private readonly lifeSigns: LifeSigns;
  private readonly requests: CodexOpenRequests;
  private readonly echoes = new Map<string, string>();
  private readonly echoedItems = new Set<string>();

  constructor(
    private readonly deps: AdapterDeps,
    private readonly emit: (event: AdapterEvent) => void,
    readonly requestedEffort: Effort,
    cwd: string,
  ) {
    this.items = new CodexItems(emit, deps.newId, cwd);
    this.lifeSigns = new LifeSigns(emit, deps.clock);
    this.requests = new CodexOpenRequests(deps, emit);
  }

  expectEcho(text: string): string {
    const id = this.deps.newId();
    this.echoes.set(id, text);
    return id;
  }

  forgetEcho(id: string): void {
    this.echoes.delete(id);
  }

  defer(deliver: (accepted: boolean) => void): boolean {
    if (this.buffered === undefined) return false;
    this.buffered.push(deliver);
    return true;
  }

  accept(id: string): void {
    this.id = id;
    this.releaseBuffered(true);
  }

  discard(failure?: Failure): void {
    this.failure = failure;
    this.releaseBuffered(false);
  }

  private releaseBuffered(accepted: boolean): void {
    const frames = this.buffered;
    this.buffered = undefined;
    this.resolveAccepted(this.id);
    for (const deliver of frames ?? []) deliver(accepted);
  }

  waitForInterruptCompletion(timeoutMs: number, interrupt: () => void): void {
    this.interruptTimer = setTimeout(interrupt, timeoutMs);
  }

  notice(text: string): void {
    this.items.notice(text);
  }

  update(method: string, params: Record<string, unknown>, reset?: string): boolean {
    if (method === "thread/tokenUsage/updated") {
      const tokens = turnTokens(params.tokenUsage, this.tokens);
      if (tokens === undefined) return false;
      this.tokens = tokens;
      this.emit({ type: "tokens.updated", tokens });
      return true;
    }
    if (method === "error") {
      if (typeof params.willRetry !== "boolean") return false;
      if (params.willRetry) this.lifeSigns.note();
      else this.failure = codexFailure(params.error, reset);
      return true;
    }
    return this.isEcho(params.item) || this.items.update(method, params);
  }

  async receiveRequest(
    method: string,
    params: Record<string, unknown>,
    nativeId: RpcId,
    session: Omit<RequestContext, "item">,
  ): Promise<unknown> {
    const item = typeof params.itemId === "string" ? this.items.get(params.itemId) : undefined;
    return this.requests.ask(method, params, nativeId, { ...session, item });
  }

  respond(requestId: string, decision: RequestDecision): void {
    if (this.interrupted !== undefined || this.finalizing)
      throw new ValidationError("Codex request is not open");
    this.requests.answer(requestId, decision);
  }

  resolveRequest(nativeId: RpcId): void {
    this.requests.drop(nativeId);
  }

  settle(status: TerminalStatus, background?: ReadonlySet<string>): void {
    clearTimeout(this.interruptTimer);
    this.finalizing = true;
    this.cancelRequests();
    this.items.settle(status, background);
  }

  cancelRequests(): void {
    this.requests.cancelAll();
  }

  private isEcho(item: unknown): boolean {
    const wire = userMessage.safeParse(item).data;
    if (wire === undefined) return false;
    if (this.echoedItems.has(wire.id)) return true;
    const text = wire.content
      ?.filter((entry) => entry.type === "text")
      .map((entry) => entry.text ?? "")
      .join("\n");
    const id = wire.clientId ?? [...this.echoes].find(([, input]) => input === text)?.[0];
    if (id === undefined || !this.echoes.delete(id)) return false;
    this.echoedItems.add(wire.id);
    return true;
  }
}
