import {
  ProviderError,
  UnsupportedError,
  type AdapterEvent,
  type Failure,
  type ModelRef,
  type OpenSessionOptions,
  type ProviderProfile,
  type ProviderSession,
  type TokenUsage,
} from "@chorus/core";

import type {
  CouncilTurnRequest,
  CouncilTurnResult,
  CouncilTurnRunner,
} from "@/domain/council/councilPorts.js";
import type { ProviderRegistryPort } from "@/domain/providers/providerPorts.js";
import {
  idleFailure,
  TurnIdleGuard,
  type TurnIdleLimits,
} from "@/domain/providers/turnIdleGuard.js";
import { getLogger, type Logger } from "@/lib/logger.js";

/** A provider session a council turn started or resumed, reported once per turn. */
export interface CouncilSessionInfo {
  readonly councilId: string;
  readonly seatId: string;
  readonly profile: ProviderProfile;
  readonly sessionId: string;
}

export interface ProviderCouncilTurnRunnerDeps {
  readonly providers: Pick<ProviderRegistryPort, "getAdapter">;
  /** The directory a turn runs in: the project checkout, or a scratch directory without a project. */
  readonly resolveCwd: (projectId: string | null) => string;
  /** Called when a turn's provider session id becomes known, so usage can be matched to Chorus. */
  readonly onProviderSession?: (info: CouncilSessionInfo) => void;
  /** How long a member may be silent before its turn is failed; unlimited when absent. */
  readonly idleLimits?: () => TurnIdleLimits;
  /**
   * Whether a turn starts without the owner's plugins, MCP servers and hooks that stop no tool;
   * never when absent, and never for a device without write access. The owner's permission rules
   * and their backend count either way.
   */
  readonly startsLean?: () => boolean;
  readonly logger?: Logger;
}

type TerminalEvent = Extract<AdapterEvent, { type: "turn.terminal" }>;

interface CollectedTurn {
  readonly terminal: TerminalEvent | null;
  readonly finalText: string;
  readonly tokens: TokenUsage | null;
}

const DECLINE_NOTE = "Council turns are read-only and cannot ask for approval.";

/**
 * Runs one council turn as an isolated, read-only prompt: a fresh provider session in Plan mode,
 * one turn, then the session is closed. Nothing is written to the thread store.
 */
export class ProviderCouncilTurnRunner implements CouncilTurnRunner {
  private readonly logger: Logger;

  constructor(private readonly deps: ProviderCouncilTurnRunnerDeps) {
    this.logger = deps.logger ?? getLogger("council.runner");
  }

  canResume(model: ModelRef): boolean {
    try {
      return this.deps.providers.getAdapter(model.profileId).capabilities().supportsResume;
    } catch {
      // A profile removed while the council runs: its own turn reports that.
      return false;
    }
  }

  async runTurn(request: CouncilTurnRequest): Promise<CouncilTurnResult> {
    throwIfAborted(request.signal);
    const { profileId } = request.model;
    const adapter = this.deps.providers.getAdapter(profileId);
    const capabilities = adapter.capabilities();
    if (!capabilities.permissionModes.includes("plan")) {
      throw new UnsupportedError("Read-only Plan mode", profileId);
    }

    const openOptions: OpenSessionOptions = {
      cwd: this.deps.resolveCwd(request.projectId),
      model: {
        model: request.model.model,
        ...(request.model.effort === undefined ? {} : { effort: request.model.effort }),
      },
      mode: "plan",
      // Voices are asked for independent answers, not for what one model noted down earlier.
      disableMemory: true,
      ...(this.deps.startsLean?.() === true && request.withoutWriteAccess !== true
        ? { lean: true, keepUserSettings: true, keepGuardHooks: true }
        : {}),
      ...(request.threadId != null && capabilities.supportsResume
        ? { resume: { nativeSessionId: request.threadId, fork: false } }
        : {}),
      ...(request.signal === undefined ? {} : { signal: request.signal }),
    };

    let session: ProviderSession;
    try {
      session = await adapter.open(openOptions);
    } catch (error) {
      throwIfAborted(request.signal);
      throw error;
    }

    try {
      return await this.playTurn(session, adapter.profile, request);
    } finally {
      await session.close().catch((error: unknown) => {
        this.logger.warn("failed to close a council session", { profileId, error });
      });
    }
  }

  private async playTurn(
    session: ProviderSession,
    profile: ProviderProfile,
    request: CouncilTurnRequest,
  ): Promise<CouncilTurnResult> {
    const { signal } = request;
    const reported = new SessionReporter((sessionId) =>
      this.reportSession(profile, request, sessionId),
    );
    reported.note(session.nativeSessionId());

    const interrupt = (): void => {
      stopTurn(session).catch((error: unknown) => {
        this.logger.warn("failed to interrupt a council turn", {
          profileId: profile.id,
          error,
        });
      });
    };
    signal?.addEventListener("abort", interrupt, { once: true });
    const silence = watchForSilence(this.deps.idleLimits);
    try {
      const decline = (requestId: string): void => {
        session
          .respond(requestId, { type: "decline", note: DECLINE_NOTE })
          .catch((error: unknown) => {
            this.logger.warn("failed to decline a council approval", {
              profileId: profile.id,
              error,
            });
          });
      };
      const collecting = collectTurn(session, reported, decline, silence.observe);
      // The turn may fail before anything awaits it; the failure is rethrown where it is awaited.
      collecting.catch(() => undefined);

      try {
        const started = session.startTurn({ text: request.prompt, attachments: [] });
        await Promise.race([started, silence.failed]);
      } catch (error) {
        await session.close().catch(() => undefined);
        await collecting.catch(() => undefined);
        throwIfAborted(signal);
        throw error;
      }
      if (signal?.aborted === true) interrupt();

      const collected = await Promise.race([collecting, silence.failed]);
      throwIfAborted(signal);
      return toResult(collected, reported.current() ?? session.nativeSessionId());
    } finally {
      silence.stop();
      this.logger.info("council turn ended", {
        councilId: request.councilId,
        seatId: request.seatId,
        profileId: profile.id,
        ...silence.outcome(),
      });
      signal?.removeEventListener("abort", interrupt);
    }
  }

  private reportSession(
    profile: ProviderProfile,
    request: CouncilTurnRequest,
    sessionId: string,
  ): void {
    try {
      this.deps.onProviderSession?.({
        councilId: request.councilId,
        seatId: request.seatId,
        profile,
        sessionId,
      });
    } catch (error) {
      this.logger.warn("failed to record a council provider session", {
        profileId: profile.id,
        error,
      });
    }
  }
}

/** Reports each distinct session id once and remembers the latest one. */
class SessionReporter {
  private latest: string | null = null;

  constructor(private readonly onNew: (sessionId: string) => void) {}

  note(sessionId: string | null | undefined): void {
    if (sessionId === null || sessionId === undefined || sessionId === this.latest) return;
    this.latest = sessionId;
    this.onNew(sessionId);
  }

  current(): string | null {
    return this.latest;
  }
}

/**
 * Reads the session's events until its single turn ends. The final text is the last non-empty
 * top-level assistant message, the same rule thread turns use; tokens come from the terminal event
 * or else the last running total.
 */
async function collectTurn(
  session: ProviderSession,
  reported: SessionReporter,
  declineRequest: (requestId: string) => void,
  observe: (event: AdapterEvent) => void,
): Promise<CollectedTurn> {
  const order: string[] = [];
  const texts = new Map<string, string>();
  let lastTokens: TokenUsage | null = null;
  let terminal: TerminalEvent | null = null;

  for await (const event of session.events) {
    // A request is declined at once, so it must not pause the wait for an answer.
    if (event.type !== "request.opened") observe(event);
    if (event.type === "session.updated") {
      reported.note(event.nativeSessionId);
    } else if (event.type === "item.updated") {
      const { item } = event;
      if (item.type === "assistant_message" && item.parentItemId === undefined) {
        if (!texts.has(item.id)) order.push(item.id);
        texts.set(item.id, item.text);
      }
    } else if (event.type === "tokens.updated") {
      lastTokens = event.tokens;
    } else if (event.type === "request.opened") {
      declineRequest(event.request.id);
    } else if (event.type === "turn.terminal") {
      terminal = event;
      break;
    }
  }

  return {
    terminal,
    finalText: lastNonEmpty(order, texts),
    tokens: terminal?.tokens ?? lastTokens,
  };
}

/** Fails a turn that goes quiet: `failed` rejects when it does. */
function watchForSilence(limits: (() => TurnIdleLimits) | undefined): {
  failed: Promise<never>;
  observe: (event: AdapterEvent) => void;
  stop: () => void;
  outcome: () => { longestSilenceMs: number | undefined; stoppedForSilence: boolean };
} {
  let stoppedForSilence = false;
  let fail: (error: ProviderError) => void = () => {};
  const failed = new Promise<never>((_resolve, reject) => {
    fail = reject;
  });
  failed.catch(() => undefined);
  const guard =
    limits === undefined
      ? undefined
      : new TurnIdleGuard(limits, (silentMs) => {
          stoppedForSilence = true;
          fail(new ProviderError(idleFailure(silentMs)));
        });
  return {
    failed,
    observe: (event) => guard?.observe(event),
    stop: () => guard?.stop(),
    outcome: () => ({ longestSilenceMs: guard?.longestSilenceMs, stoppedForSilence }),
  };
}

function lastNonEmpty(order: readonly string[], texts: ReadonlyMap<string, string>): string {
  for (let index = order.length - 1; index >= 0; index -= 1) {
    const id = order[index];
    const text = id === undefined ? "" : (texts.get(id) ?? "");
    if (text !== "") return text;
  }
  return "";
}

function toResult(collected: CollectedTurn, sessionId: string | null): CouncilTurnResult {
  const { terminal } = collected;
  if (terminal === null) {
    throw new ProviderError(
      failureOf("The provider session ended before the council turn finished", true),
    );
  }
  if (terminal.status === "failed") {
    throw new ProviderError(
      terminal.failure ?? failureOf("The council turn failed without error details", false),
    );
  }
  if (terminal.status === "interrupted") {
    throw new ProviderError(failureOf("The council turn was interrupted", true));
  }
  return {
    rawText: collected.finalText,
    inputTokens: collected.tokens?.inputTokens ?? 0,
    outputTokens: collected.tokens?.outputTokens ?? 0,
    threadId: sessionId,
  };
}

function failureOf(message: string, retryable: boolean): Failure {
  return { class: "provider_error", message, retryable };
}

/** Interrupts the running turn, or closes the session when the CLI cannot interrupt. */
async function stopTurn(session: ProviderSession): Promise<void> {
  if (session.capabilities.supportsInterrupt) {
    try {
      await session.interrupt();
      return;
    } catch {
      // Fall through: a session that cannot be interrupted is closed instead.
    }
  }
  await session.close();
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted !== true) return;
  const error = new Error("The council turn was cancelled");
  error.name = "AbortError";
  throw error;
}
