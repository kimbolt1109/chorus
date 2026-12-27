import type {
  AdapterEvent,
  Effort,
  OpenSessionOptions,
  SessionStatus,
  UsageSnapshot,
} from "@chorus/core";
import { z } from "zod";

import { JsonRpcError } from "@/infrastructure/process/jsonRpcPeer.js";
import type { AdapterDeps } from "@/infrastructure/providers/adapterDeps.js";
import { AsyncQueue } from "@/lib/asyncQueue.js";

import { redactText } from "./codexFailure.js";
import type { RpcId } from "./codexOpenRequests.js";
import { unsupportedRequest } from "./codexRequests.js";
import type { SubagentTurn } from "./codexSubagents.js";
import type { CodexTurn } from "./codexTurn.js";
import { exhaustedReset, mergeRateLimits, quotaSnapshot } from "./codexUsage.js";

const turnFields = z.object({
  id: z.string().min(1),
  status: z.string().optional(),
  error: z.unknown().optional(),
});
export const turnResult = z.object({ turn: turnFields });
export type WireTurn = z.infer<typeof turnFields>;

const notificationFields = z.looseObject({ threadId: z.string(), turnId: z.string().optional() });
const rpcId = z.union([z.string(), z.number()]);
const threadSettings = z.object({ model: z.string().optional(), effort: z.string().nullish() });
const runtimeRequests = new Set([
  "item/commandExecution/requestApproval",
  "item/fileChange/requestApproval",
  "item/permissions/requestApproval",
  "item/tool/requestUserInput",
]);

export function isTurnNotification(method: string, params: unknown): boolean {
  switch (method) {
    case "account/rateLimits/updated":
    case "thread/settings/updated":
      return false;
    case "turn/started":
    case "turn/completed":
    case "serverRequest/resolved":
      return true;
    default:
      return notificationFields.safeParse(params).data?.turnId !== undefined;
  }
}

export class CodexEvents {
  private readonly queue = new AsyncQueue<AdapterEvent>();
  readonly stream: AsyncIterable<AdapterEvent> = this.queue;
  threadId: string | null = null;
  private status: SessionStatus = "starting";
  private version?: string;
  private effectiveModel?: string;
  private limits?: ReturnType<typeof mergeRateLimits>;
  private latestUsage: UsageSnapshot | null = null;

  constructor(
    private readonly profileId: string,
    private readonly deps: AdapterDeps,
    private readonly session: Pick<OpenSessionOptions, "cwd" | "sessionGrantsOnly">,
  ) {
    this.sessionStatus("starting");
  }

  ready(thread: { threadId: string; version?: string; model?: string }): void {
    this.threadId = thread.threadId;
    this.version = thread.version;
    this.effectiveModel = thread.model;
    this.sessionStatus("ready");
  }

  emit(event: AdapterEvent): void {
    this.queue.push(event);
  }

  end(): void {
    this.queue.end();
  }

  sessionStatus(status: SessionStatus, detail?: string): void {
    this.status = status;
    this.emit({
      type: "session.updated",
      status,
      nativeSessionId: this.threadId ?? undefined,
      cliVersion: this.version,
      model: this.effectiveModel,
      detail,
    });
  }

  start(turn: CodexTurn): void {
    if (turn.started) return;
    turn.started = true;
    this.sessionStatus("running");
    this.emit({ type: "turn.started", nativeTurnId: turn.id });
  }

  quotaReset(): string | undefined {
    return exhaustedReset(this.latestUsage);
  }

  updateQuota(raw: unknown, source: UsageSnapshot["source"]): boolean {
    const limits = mergeRateLimits(raw, this.limits);
    if (limits === undefined) return false;
    this.limits = limits;
    this.latestUsage = quotaSnapshot(limits, this.profileId, this.deps.clock(), source);
    if (this.latestUsage !== null) this.emit({ type: "quota.updated", usage: this.latestUsage });
    return true;
  }

  notify(
    method: string,
    raw: unknown,
    turn: CodexTurn | undefined,
    effort: Effort,
  ): WireTurn | undefined {
    if (method === "account/rateLimits/updated") {
      if (!this.updateQuota(raw, "live-event")) this.ignored(method);
      return;
    }
    const { data: params } = notificationFields.safeParse(raw);
    if (params === undefined || params.threadId !== this.threadId) {
      this.ignored(method);
      return;
    }
    if (method === "serverRequest/resolved") {
      const id = rpcId.safeParse(params.requestId).data;
      if (id !== undefined) turn?.resolveRequest(id);
      return;
    }
    if (method === "thread/settings/updated") {
      this.settingsUpdated(params.threadSettings, turn?.requestedEffort ?? effort);
      return;
    }
    if (method === "turn/started" || method === "turn/completed") {
      const wire = turnFields.safeParse(params.turn).data;
      if (wire === undefined) {
        this.ignored(method);
        return;
      }
      if (turn === undefined || turn.finalizing || turn.id !== wire.id) return;
      if (method === "turn/completed") return wire;
      this.start(turn);
      return;
    }
    if (
      turn === undefined ||
      turn.finalizing ||
      params.turnId === undefined ||
      turn.id !== params.turnId
    ) {
      this.ignored(method);
      return;
    }
    this.start(turn);
    if (!turn.update(method, params, this.quotaReset())) this.ignored(method);
    return undefined;
  }

  /** `helper` is the subagent's turn that asks, when it is not the session's own `turn`. */
  async request(
    method: string,
    raw: unknown,
    nativeId: RpcId,
    turn?: CodexTurn,
    helper?: SubagentTurn,
  ): Promise<unknown> {
    const unsupported = unsupportedRequest(method);
    if (unsupported.notice) {
      const deliver = () => this.notice(unsupported.message, turn);
      if (
        !turn?.defer((accepted) => {
          if (accepted) deliver();
        })
      )
        deliver();
      throw new JsonRpcError(-32601, unsupported.message);
    }
    if (!runtimeRequests.has(method)) {
      this.ignored(method);
      throw new JsonRpcError(-32601, unsupported.message);
    }
    const params = notificationFields.safeParse(raw).data;
    if (params !== undefined && helper !== undefined)
      return this.askOwner(helper, method, params, nativeId, turn);
    if (turn === undefined || turn.finalizing || turn.interrupted !== undefined)
      throw noActiveTurn();
    if (params === undefined || params.threadId !== this.threadId || params.turnId === undefined)
      throw noActiveTurn();

    if (turn.id === undefined) {
      return new Promise((resolve, reject) => {
        if (
          !turn.defer((accepted) => {
            if (accepted) void this.request(method, raw, nativeId, turn).then(resolve, reject);
            else reject(noActiveTurn());
          })
        )
          reject(noActiveTurn());
      });
    }
    if (params.turnId !== turn.id) throw noActiveTurn();
    this.start(turn);
    return this.askOwner(turn, method, params, nativeId, turn);
  }

  private async askOwner(
    asker: CodexTurn | SubagentTurn,
    method: string,
    params: Record<string, unknown>,
    nativeId: RpcId,
    turn: CodexTurn | undefined,
  ): Promise<unknown> {
    try {
      return await asker.receiveRequest(method, params, nativeId, this.session);
    } catch (error) {
      if (error instanceof JsonRpcError && error.code === -32601) this.notice(error.message, turn);
      else if (error instanceof JsonRpcError && error.code === -32602) this.ignored(method);
      throw error;
    }
  }

  private settingsUpdated(raw: unknown, requested: Effort): void {
    const settings = threadSettings.safeParse(raw).data;
    if (settings === undefined) {
      this.ignored("thread/settings/updated");
      return;
    }
    this.effectiveModel = settings.model ?? this.effectiveModel;
    this.sessionStatus(this.status);
    if (settings.effort != null && settings.effort !== requested) {
      this.deps.logger.warn("Codex is using a different reasoning effort than requested", {
        requestedEffort: requested,
        effectiveEffort: redactText(settings.effort),
      });
    }
  }

  private notice(text: string, turn?: CodexTurn): void {
    if (turn !== undefined && !turn.finalizing) {
      this.start(turn);
      turn.notice(text);
      return;
    }
    this.emit({
      type: "item.updated",
      item: { id: this.deps.newId(), type: "notice", status: "completed", level: "warning", text },
    });
  }

  private ignored(method: string): void {
    const name = /^[a-zA-Z0-9/]{1,80}$/.test(method) ? method : "unknown";
    this.deps.logger.debug("Ignoring unhandled or malformed Codex frame", { method: name });
  }
}

function noActiveTurn(): JsonRpcError {
  return new JsonRpcError(-32800, "Codex request has no active turn");
}
