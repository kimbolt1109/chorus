import { JsonRpcError } from "@/infrastructure/process/jsonRpcPeer.js";
import type { ApprovalDesk } from "@/infrastructure/providers/acp/acpApprovals.js";
import type { AcpFlavor } from "@/infrastructure/providers/acp/acpFlavor.js";
import {
  PermissionRequestSchema,
  UpdateEnvelopeSchema,
} from "@/infrastructure/providers/acp/acpMessages.js";
import {
  CANCELLED_OUTCOME,
  isInteractionRequest,
  isReadOnlyToolKind,
  offeredOptions,
  outcomeForDecision,
  type PermissionOutcome,
} from "@/infrastructure/providers/acp/acpPermissions.js";
import type { IdleGuard, TurnLedger } from "@/infrastructure/providers/acp/acpTurn.js";
import { failureText } from "@/infrastructure/providers/acp/redact.js";
import type { Logger } from "@/lib/logger.js";

/** The part of a running turn the agent's messages feed. */
export interface InboundTurn {
  ledger: TurnLedger;
  guard: IdleGuard;
  /** The user stopped the turn; a request that arrives now is answered cancelled. */
  interrupted: boolean;
}

export interface InboundOptions {
  log: Logger;
  desk: ApprovalDesk;
  flavor: AcpFlavor;
  /** Null while the session id is still unknown (during session/new). */
  sessionId: () => string | null;
  turn: () => InboundTurn | null;
  /** The agent changed its own model, effort or mode (`config_option_update`, `current_mode_update`). */
  onConfigUpdate: (update: { sessionUpdate: string; [key: string]: unknown }) => void;
  /** The agent printed a sign-in link instead of a JSON-RPC frame. */
  onSignInLink: () => void;
  /** True while the session is held read-only: a request for any tool that is not a read is declined. */
  readOnly?: () => boolean;
  /** True when no grant may outlast the session. */
  sessionGrantsOnly?: () => boolean;
}

const CONFIG_UPDATES: ReadonlySet<string> = new Set([
  "config_option_update",
  "current_mode_update",
]);
const SIGN_IN_LINE = /Open the following link to authenticate/i;
const PREVIEW_MAX = 60;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;

/** Routes what the agent sends (updates, permission requests, noise) into the current turn. */
export class InboundRouter {
  constructor(private readonly options: InboundOptions) {}

  onNotification = (method: string, params: unknown): void => {
    const { log } = this.options;
    if (method !== "session/update") {
      log.debug("ignoring a notification", { method });
      return;
    }
    const envelope = UpdateEnvelopeSchema.safeParse(params);
    if (!envelope.success) {
      log.debug("ignoring a malformed session/update");
      return;
    }
    const sessionId = this.options.sessionId();
    if (sessionId !== null && envelope.data.sessionId !== sessionId) {
      log.debug("ignoring an update for another session");
      return;
    }
    if (CONFIG_UPDATES.has(envelope.data.update.sessionUpdate)) {
      this.options.onConfigUpdate(envelope.data.update);
      return;
    }
    const turn = this.options.turn();
    if (turn === null) {
      log.debug("late update outside a turn", { kind: envelope.data.update.sessionUpdate });
      return;
    }
    turn.guard.touch();
    turn.ledger.applyUpdate(envelope.data.update);
  };

  onRequest = (method: string, params: unknown): Promise<unknown> => {
    if (method === "session/request_permission") return this.askPermission(params);
    if (method === "elicitation/create") return Promise.resolve({ action: "cancel" });
    return Promise.reject(new JsonRpcError(METHOD_NOT_FOUND, `method not found: ${method}`));
  };

  onProtocolError = (line: string): void => {
    if (SIGN_IN_LINE.test(line)) this.options.onSignInLink();
    this.options.log.debug("skipping a stdout line that is not a JSON-RPC frame", {
      preview: failureText(line.trim(), PREVIEW_MAX),
    });
  };

  private askPermission(params: unknown): Promise<{ outcome: PermissionOutcome }> {
    const { log, desk, flavor } = this.options;
    const parsed = PermissionRequestSchema.safeParse(params);
    if (!parsed.success) {
      return Promise.reject(
        new JsonRpcError(INVALID_PARAMS, "invalid session/request_permission params"),
      );
    }
    const turn = this.options.turn();
    const options = offeredOptions(parsed.data, {
      sessionGrantsOnly: this.options.sessionGrantsOnly?.(),
      nameLastingGrant: flavor.nameLastingGrant,
    });
    if (
      turn === null ||
      turn.interrupted ||
      options.length === 0 ||
      isInteractionRequest(parsed.data)
    ) {
      log.warn("answering a permission request with cancelled", {
        hasTurn: turn !== null,
        interrupted: turn?.interrupted === true,
      });
      return Promise.resolve({ outcome: CANCELLED_OUTCOME });
    }
    turn.guard.touch();
    turn.ledger.upsertToolCall(parsed.data.toolCall);
    if (this.options.readOnly?.() === true && !isReadOnlyToolKind(parsed.data.toolCall.kind)) {
      log.warn("declining a permission request: the session is read-only", {
        kind: parsed.data.toolCall.kind,
      });
      return Promise.resolve({ outcome: outcomeForDecision({ type: "decline" }, options) });
    }
    const facts = flavor.normalizeToolCall(parsed.data.toolCall);
    return desk.ask(parsed.data, options, facts).then((outcome) => ({ outcome }));
  }
}
