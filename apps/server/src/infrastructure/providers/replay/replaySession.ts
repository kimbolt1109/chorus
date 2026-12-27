import {
  ConflictError,
  UnsupportedError,
  type AdapterEvent,
  type ModelSelection,
  type PermissionMode,
  type ProviderCapabilities,
  type ProviderSession,
  type RequestDecision,
  type TurnInput,
} from "@chorus/core";

import type { AdapterDeps } from "@/infrastructure/providers/adapterDeps.js";
import { AsyncQueue } from "@/lib/asyncQueue.js";

import { ECHO_SCENARIO } from "./builtinScenarios.js";
import { REPLAY_VERSION, speedFactorOf } from "./replayCatalog.js";
import { ReplayTurn } from "./replayTurn.js";
import { RequestRegistry } from "./requestRegistry.js";
import type { ScenarioEntry, ScenarioMemory } from "./scenarios.js";
import { createScheduler } from "./scheduler.js";
import { findScenario, planScenario } from "./scenarioMatcher.js";

export interface ReplaySessionConfig {
  profileId: string;
  nativeSessionId: string;
  capabilities: ProviderCapabilities;
  deps: AdapterDeps;
  stepDelayMs: number;
  entries: readonly ScenarioEntry[];
  /** What the session's native id remembers between turns; shared with a later resume of it. */
  memory: ScenarioMemory;
  cwd: string;
  model: ModelSelection;
  mode: PermissionMode;
  /** The role prompt (systemPromptAppend) the session was opened with, or null. */
  role: string | null;
}

/** The ProviderSession contract over scripted turns. Model and mode changes apply to the next turn. */
export class ReplaySession implements ProviderSession {
  readonly capabilities: ProviderCapabilities;
  readonly events: AsyncIterable<AdapterEvent>;
  private readonly config: ReplaySessionConfig;
  private readonly queue = new AsyncQueue<AdapterEvent>();
  private readonly requests: RequestRegistry;
  private readonly remembered = new Set<string>();
  private active: ReplayTurn | null = null;
  private closed = false;
  private closing: Promise<void> | null = null;
  private model: ModelSelection;
  private mode: PermissionMode;

  constructor(config: ReplaySessionConfig) {
    this.config = config;
    this.capabilities = config.capabilities;
    this.events = this.queue;
    this.model = config.model;
    this.mode = config.mode;
    this.requests = new RequestRegistry((event) => this.push(event));
    this.push({
      type: "session.updated",
      status: "ready",
      nativeSessionId: config.nativeSessionId,
      model: config.model.model,
      cliVersion: REPLAY_VERSION,
    });
  }

  nativeSessionId(): string | null {
    return this.config.nativeSessionId;
  }

  async startTurn(input: TurnInput): Promise<void> {
    if (this.closed) throw new ConflictError("the replay session is closed");
    if (this.active !== null) throw new ConflictError("a turn is already running on this session");
    this.rejectUnsupportedAttachments(input);
    const { deps } = this.config;
    const entry = findScenario(this.config.entries, input.text, this.config.role) ?? ECHO_SCENARIO;
    const steps = planScenario(entry, {
      text: input.text,
      now: deps.clock(),
      role: this.config.role,
      memory: this.config.memory,
    });
    const turn = new ReplayTurn({
      profileId: this.config.profileId,
      steps,
      mode: this.mode,
      cwd: this.config.cwd,
      scheduler: createScheduler({
        stepDelayMs: this.config.stepDelayMs,
        speedFactor: speedFactorOf(this.model.model),
      }),
      requests: this.requests,
      remembered: this.remembered,
      newId: deps.newId,
      clock: deps.clock,
      emit: (event) => this.push(event),
      onFinished: () => this.finishTurn(),
    });
    this.active = turn;
    deps.logger.debug("replay turn started", { scenario: entry.id, steps: steps.length });
    this.push({ type: "turn.started", nativeTurnId: deps.newId() });
    this.push({
      type: "session.updated",
      status: "running",
      nativeSessionId: this.config.nativeSessionId,
    });
    turn.start();
  }

  async steer(input: TurnInput): Promise<void> {
    const turn = this.active;
    if (turn === null) {
      throw new ConflictError("no turn is running, so there is nothing to steer");
    }
    this.rejectUnsupportedAttachments(input);
    turn.steer(input.text);
  }

  async interrupt(): Promise<void> {
    await this.active?.interrupt();
  }

  async respond(requestId: string, decision: RequestDecision): Promise<void> {
    this.requests.respond(requestId, decision);
  }

  async setModel(model: ModelSelection): Promise<void> {
    speedFactorOf(model.model);
    this.model = model;
  }

  async setMode(mode: PermissionMode): Promise<void> {
    this.mode = mode;
  }

  close(): Promise<void> {
    if (this.closing === null) this.closing = this.shutdown();
    return this.closing;
  }

  private async shutdown(): Promise<void> {
    this.closed = true;
    await this.interrupt();
    this.push({
      type: "session.updated",
      status: "stopped",
      nativeSessionId: this.config.nativeSessionId,
    });
    this.queue.end();
  }

  private finishTurn(): void {
    this.active = null;
    if (this.closed) return;
    this.push({
      type: "session.updated",
      status: "ready",
      nativeSessionId: this.config.nativeSessionId,
    });
  }

  private rejectUnsupportedAttachments(input: TurnInput): void {
    if (this.capabilities.supportsImages) return;
    if (input.attachments.some((attachment) => attachment.kind === "image")) {
      throw new UnsupportedError("image attachments", this.config.profileId);
    }
  }

  private push(event: AdapterEvent): void {
    this.queue.push(event);
  }
}
