import {
  ConflictError,
  ProviderError,
  ValidationError,
  type AdapterEvent,
  type Failure,
  type ModelSelection,
  type OpenSessionOptions,
  type PermissionMode,
  type ProviderProfile,
  type ProviderSession,
  type RequestDecision,
  type SessionStatus,
  type TurnInput,
  type UsageSnapshot,
} from "@chorus/core";
import { z } from "zod";

import { JsonRpcError } from "@/infrastructure/process/jsonRpcPeer.js";
import type { AdapterDeps } from "@/infrastructure/providers/adapterDeps.js";
import { AsyncQueue } from "@/lib/asyncQueue.js";

import { codexFailure } from "./codexFailure.js";
import { codexCapabilities, modelSettings, permissionSettings, turnInput } from "./codexOptions.js";
import { CodexProcess } from "./codexProcess.js";
import { unsupportedRequest } from "./codexRequests.js";
import { CodexTurn, type RpcId, type TerminalStatus } from "./codexTurn.js";
import { exhaustedReset, mergeRateLimits, quotaSnapshot } from "./codexUsage.js";

const turnFields = z.object({
  id: z.string().min(1),
  status: z.string().optional(),
  error: z.unknown().optional(),
});
const turnResult = z.object({ turn: turnFields });
const notificationFields = z.looseObject({ threadId: z.string(), turnId: z.string().optional() });
const rpcId = z.union([z.string(), z.number()]);

export class CodexSession implements ProviderSession {
  readonly capabilities = codexCapabilities();
  private readonly queue = new AsyncQueue<AdapterEvent>();
  readonly events: AsyncIterable<AdapterEvent> = this.queue;
  private readonly process: CodexProcess;
  private active?: CodexTurn;
  private lastTurnId?: string;
  private threadId: string | null = null;
  private version?: string;
  private effectiveModel?: string;
  private model: Required<ModelSelection>;
  private mode: PermissionMode;
  private limits?: ReturnType<typeof mergeRateLimits>;
  private latestUsage: UsageSnapshot | null = null;
  private closing?: Promise<void>;
  private dead = false;

  constructor(
    binary: string,
    private readonly profile: ProviderProfile,
    private readonly deps: AdapterDeps,
    private readonly options: OpenSessionOptions,
  ) {
    this.model = modelSettings(options.model);
    this.mode = options.mode;
    this.sessionStatus("starting");
    this.process = new CodexProcess(binary, options.cwd, profile, deps, {
      onNotification: (method, params) => this.notify(method, params),
      onRequest: (method, params, id) => this.receiveRequest(method, params, id),
    });
    void this.process.disconnected.then((failure) => this.disconnect(failure));
  }

  async initialize(): Promise<void> {
    const { threadId, version, model } = await this.process.openThread(
      this.options,
      this.profile.id,
    );
    if (this.dead || this.closing !== undefined || this.options.signal?.aborted)
      throw new ProviderError(
        this.process.transportFailure("Codex startup ended before the thread was ready"),
      );
    this.threadId = threadId;
    this.version = version;
    this.effectiveModel = model;
    this.sessionStatus("ready");
  }

  nativeSessionId(): string | null {
    return this.threadId;
  }

  async startTurn(input: TurnInput): Promise<void> {
    const threadId = this.requireThread();
    if (this.active !== undefined) throw new ConflictError("Codex already has a running turn");
    const wireInput = turnInput(input);
    const turn = new CodexTurn(this.deps, (event) => this.queue.push(event));
    const clientUserMessageId = turn.expectEcho(input.text);
    this.active = turn;
    const { approvalPolicy, approvalsReviewer, sandboxPolicy } = permissionSettings(
      this.mode,
      this.profile.id,
    );
    try {
      const response = turnResult.safeParse(
        await this.runtimeRequest("turn/start", {
          threadId,
          input: wireInput,
          clientUserMessageId,
          ...this.model,
          approvalPolicy,
          approvalsReviewer,
          sandboxPolicy,
          summary: "none",
        }),
      );
      if (!response.success) {
        const failure = this.process.transportFailure("Malformed Codex turn/start response");
        this.disconnect(failure);
        throw new ProviderError(failure);
      }
      turn.accept(response.data.turn.id);
      this.completeFromFrame(turn, response.data.turn);
    } catch (error) {
      const failure = codexFailure(error, exhaustedReset(this.latestUsage));
      if (this.active === turn && !turn.finalizing) await this.finishFailed(turn, failure);
      throw new ProviderError(turn.failure ?? failure);
    }
  }

  async steer(input: TurnInput): Promise<void> {
    const threadId = this.requireThread();
    const turn = this.active;
    if (turn === undefined || turn.finalizing || turn.interrupted !== undefined)
      throw new ConflictError("Codex has no turn to steer");
    const wireInput = turnInput(input);
    const expectedTurnId = await turn.accepted;
    if (
      expectedTurnId === undefined ||
      this.active !== turn ||
      turn.finalizing ||
      turn.interrupted !== undefined
    )
      throw new ConflictError("Codex has no turn to steer");
    const clientUserMessageId = turn.expectEcho(input.text);
    try {
      await this.runtimeRequest("turn/steer", {
        threadId,
        expectedTurnId,
        input: wireInput,
        clientUserMessageId,
      });
    } catch (error) {
      turn.forgetEcho(clientUserMessageId);
      throw error;
    }
  }

  async interrupt(): Promise<void> {
    const turn = this.active;
    if (turn === undefined || turn.finalizing) return;
    turn.interrupted ??= this.interruptTurn(turn);
    await turn.interrupted;
  }

  async respond(requestId: string, decision: RequestDecision): Promise<void> {
    if (this.active === undefined) throw new ValidationError("Codex request is not open");
    this.active.respond(requestId, decision);
  }

  async setModel(model: ModelSelection): Promise<void> {
    this.requireThread();
    this.model = modelSettings(model);
  }

  async setMode(mode: PermissionMode): Promise<void> {
    permissionSettings(mode, this.profile.id);
    this.requireThread();
    this.mode = mode;
  }

  close(): Promise<void> {
    this.closing ??= this.shutdown();
    return this.closing;
  }

  private async interruptTurn(turn: CodexTurn): Promise<void> {
    const turnId = await turn.accepted;
    if (turnId === undefined || this.active !== turn || turn.finalizing) return;
    try {
      await this.runtimeRequest(
        "turn/interrupt",
        { threadId: this.threadId, turnId },
        10_000,
        (error) => /no active turn to interrupt/i.test(error.message),
      );
    } catch (error) {
      turn.interrupted = undefined;
      throw error;
    }
  }

  private requireThread(): string {
    if (this.threadId === null || this.dead || this.closing !== undefined)
      throw new ConflictError("Codex session is closed");
    return this.threadId;
  }

  private async runtimeRequest(
    method: string,
    params: unknown,
    timeoutMs?: number,
    ignore?: (error: JsonRpcError) => boolean,
  ): Promise<unknown> {
    try {
      return await this.process.peer.request(method, params, { timeoutMs });
    } catch (error) {
      if (error instanceof JsonRpcError && ignore?.(error)) return undefined;
      const failure = codexFailure(error, exhaustedReset(this.latestUsage));
      if (failure.class !== "transport_error" || this.closing !== undefined)
        throw new ProviderError(failure);
      const disconnected = await this.process.close().then(
        () => this.process.disconnected,
        () => this.process.transportFailure(failure.message),
      );
      this.disconnect(disconnected);
      throw new ProviderError(disconnected);
    }
  }

  private notify(method: string, raw: unknown): void {
    if (this.dead || this.closing !== undefined) return;
    if (method === "account/rateLimits/updated") {
      if (!this.updateQuota(raw, "live-event")) this.ignored(method);
      return;
    }
    const { data: params } = notificationFields.safeParse(raw);
    if (params === undefined || this.threadId === null || params.threadId !== this.threadId) {
      this.ignored(method);
      return;
    }
    if (method === "serverRequest/resolved") {
      const id = rpcId.safeParse(params.requestId).data;
      if (id !== undefined) this.active?.resolveRequest(id);
      return;
    }
    if (method === "thread/settings/updated") {
      const model = z.object({ model: z.string() }).safeParse(params.threadSettings).data?.model;
      if (model !== undefined) this.effectiveModel = model;
      return;
    }
    const turn = this.active;
    if (method === "turn/started" || method === "turn/completed") {
      const wire = turnFields.safeParse(params.turn).data;
      if (wire === undefined) {
        this.ignored(method);
        return;
      }
      if (turn === undefined || !this.matchTurn(turn, wire.id)) return;
      if (method === "turn/started") this.markStarted(turn);
      else this.completeFromFrame(turn, wire);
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
    this.markStarted(turn);
    if (!turn.update(method, params, exhaustedReset(this.latestUsage))) this.ignored(method);
  }

  private matchTurn(turn: CodexTurn, id: string): boolean {
    if (turn.id !== undefined) return turn.id === id;
    if (id === this.lastTurnId) return false;
    turn.accept(id);
    return true;
  }

  private async receiveRequest(method: string, raw: unknown, nativeId: RpcId): Promise<unknown> {
    const unsupported = unsupportedRequest(method);
    const turn = this.active;
    if (unsupported.notice) {
      this.notice(unsupported.message);
      throw new JsonRpcError(-32601, unsupported.message);
    }
    if (
      !/^(item\/(commandExecution|fileChange|permissions)\/requestApproval|item\/tool\/requestUserInput)$/.test(
        method,
      )
    ) {
      this.ignored(method);
      throw new JsonRpcError(-32601, unsupported.message);
    }
    const params = notificationFields.safeParse(raw).data;
    if (
      turn === undefined ||
      turn.finalizing ||
      turn.interrupted !== undefined ||
      params === undefined ||
      params.threadId !== this.threadId ||
      params.turnId === undefined ||
      params.turnId !== turn.id
    ) {
      throw new JsonRpcError(-32800, "Codex request has no active turn");
    }
    this.markStarted(turn);
    try {
      return await turn.receiveRequest(method, params, nativeId);
    } catch (error) {
      if (error instanceof JsonRpcError && error.code === -32601) this.notice(error.message);
      else if (error instanceof JsonRpcError && error.code === -32602) this.ignored(method);
      throw error;
    }
  }

  private notice(text: string): void {
    if (this.dead || this.closing !== undefined) return;
    if (this.active !== undefined) {
      this.markStarted(this.active);
      this.active.notice(text);
    } else
      this.queue.push({
        type: "item.updated",
        item: {
          id: this.deps.newId(),
          type: "notice",
          status: "completed",
          level: "warning",
          text,
        },
      });
  }

  private markStarted(turn: CodexTurn): void {
    if (turn.started) return;
    turn.started = true;
    this.sessionStatus("running");
    this.queue.push({ type: "turn.started", nativeTurnId: turn.id });
  }

  private completeFromFrame(turn: CodexTurn, wire: z.infer<typeof turnFields>): void {
    if (this.active !== turn || turn.finalizing) return;
    if (wire.status === "failed") {
      const failure =
        wire.error == null
          ? (turn.failure ?? codexFailure(undefined))
          : codexFailure(wire.error, exhaustedReset(this.latestUsage));
      void this.finishFailed(turn, failure);
    } else if (wire.status === "interrupted" || wire.status === "completed") {
      this.finish(
        turn,
        wire.status === "interrupted" || turn.interrupted !== undefined
          ? "interrupted"
          : "completed",
        true,
      );
    }
  }

  private async finishFailed(turn: CodexTurn, failure: Failure): Promise<void> {
    turn.finalizing = true;
    if (failure.class === "usage_limit" && failure.resetsAt === undefined) {
      try {
        const raw = await this.process.peer.request("account/rateLimits/read", null, {
          timeoutMs: 3000,
        });
        if (this.active === turn) this.updateQuota(raw, "cli-call");
      } catch {
        this.deps.logger.debug("Codex could not read quota after a usage-limit failure");
      }
      failure = { ...failure, resetsAt: exhaustedReset(this.latestUsage) };
    }
    this.finish(turn, "failed", true, failure);
  }

  private finish(
    turn: CodexTurn,
    status: TerminalStatus,
    reusable: boolean,
    failure?: Failure,
  ): void {
    if (this.active !== turn) return;
    this.active = undefined;
    this.lastTurnId = turn.id;
    turn.failure = failure;
    this.markStarted(turn);
    turn.settle(status);
    this.queue.push({
      type: "turn.terminal",
      status,
      failure,
      sessionReusable: reusable,
      tokens: turn.tokens,
    });
    if (reusable) this.sessionStatus("ready");
  }

  private updateQuota(raw: unknown, source: UsageSnapshot["source"]): boolean {
    const limits = mergeRateLimits(raw, this.limits);
    if (limits === undefined) return false;
    this.limits = limits;
    this.latestUsage = quotaSnapshot(limits, this.profile.id, this.deps.clock(), source);
    if (this.latestUsage !== null)
      this.queue.push({ type: "quota.updated", usage: this.latestUsage });
    return true;
  }

  private sessionStatus(status: SessionStatus, detail?: string): void {
    this.queue.push({
      type: "session.updated",
      status,
      nativeSessionId: this.threadId ?? undefined,
      cliVersion: this.version,
      model: this.effectiveModel,
      detail,
    });
  }

  private disconnect(failure: Failure): void {
    if (this.dead || this.closing !== undefined) return;
    this.dead = true;
    if (this.active !== undefined) this.finish(this.active, "failed", false, failure);
    this.sessionStatus("error", failure.message);
    this.queue.end();
    void this.process
      .close()
      .catch(() => this.deps.logger.debug("Codex app-server shutdown failed"));
  }

  private async shutdown(): Promise<void> {
    if (this.active !== undefined) this.finish(this.active, "interrupted", false);
    try {
      await this.process.close();
    } catch (error) {
      throw new ProviderError(codexFailure(error));
    } finally {
      if (!this.dead) this.sessionStatus("stopped");
      this.queue.end();
    }
  }

  private ignored(method: string): void {
    const name = /^[a-zA-Z0-9/]{1,80}$/.test(method) ? method : "unknown";
    this.deps.logger.debug("Ignoring unhandled or malformed Codex frame", { method: name });
  }
}
