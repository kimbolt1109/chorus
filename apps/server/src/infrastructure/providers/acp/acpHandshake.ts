import {
  ProviderError,
  UnsupportedError,
  type AdapterEvent,
  type McpServerSpec,
  type ModelSelection,
  type OpenSessionOptions,
  type ProviderCapabilities,
} from "@chorus/core";

import type { CliProcess } from "@/infrastructure/process/cliProcess.js";
import { JsonRpcError } from "@/infrastructure/process/jsonRpcPeer.js";
import {
  mergeConfigOptions,
  nextConfigCall,
  parseSessionConfig,
  withCurrent,
  type DesiredSelection,
  type SessionConfig,
} from "@/infrastructure/providers/acp/acpConfig.js";
import type { AcpFlavor, ModeMapping } from "@/infrastructure/providers/acp/acpFlavor.js";
import {
  ConfigOptionsResultSchema,
  InitializeResultSchema,
  SessionSetupSchema,
  readAgentFacts,
  type AgentFacts,
} from "@/infrastructure/providers/acp/acpMessages.js";
import { failureForPromptError } from "@/infrastructure/providers/acp/acpOutcome.js";
import { failureText, redactedTail } from "@/infrastructure/providers/acp/redact.js";
import type { Logger } from "@/lib/logger.js";

export type RequestFn = (method: string, params: unknown, timeoutMs: number) => Promise<unknown>;

export interface HandshakeInput {
  request: RequestFn;
  flavor: AcpFlavor;
  options: OpenSessionOptions;
  mapping: ModeMapping;
  profileId: string;
  startupMs: number;
  requestMs: number;
  log: Logger;
}

export interface HandshakeResult {
  agent: AgentFacts;
  sessionId: string;
  selection: SelectionKeeper;
  capabilities: ProviderCapabilities;
}

const STDERR_TAIL_CHARS = 1500;
const CLIENT_INFO = { title: "Chorus", version: "0.1.0" };

/** initialize, then session/new | resume | load | fork, then the stored model, effort and mode. */
export async function performHandshake(input: HandshakeInput): Promise<HandshakeResult> {
  const { request, flavor, options, log } = input;
  const initialized = await send(
    request,
    "initialize",
    {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: flavor.clientName, ...CLIENT_INFO },
    },
    input.startupMs,
  );
  const parsedInit = InitializeResultSchema.safeParse(initialized);
  if (!parsedInit.success) throw providerFailure("the agent sent an unreadable initialize result");
  const agent = readAgentFacts(parsedInit.data);

  const { method, params } = sessionRequest(input, agent);
  const setupResult = SessionSetupSchema.safeParse(
    await send(request, method, params, input.startupMs),
  );
  if (!setupResult.success) throw providerFailure(`the agent sent an unreadable ${method} result`);
  const sessionId = setupResult.data.sessionId ?? options.resume?.nativeSessionId;
  if (sessionId === undefined) throw providerFailure(`${method} did not return a session id`);

  const desired: DesiredSelection = {
    model: options.model,
    sessionModes: input.mapping.sessionModes,
  };
  const reapply = flavor.reapplyOnResume || options.resume === undefined;
  const selection = new SelectionKeeper(
    parseSessionConfig(setupResult.data),
    desired,
    input.mapping,
    reapply,
  );
  await selection.apply((m, p) => send(request, m, p, input.requestMs), sessionId, log);
  return {
    agent,
    sessionId,
    selection,
    capabilities: flavor.sessionCapabilities(agent, selection.config),
  };
}

/** The `session.updated` that tells the caller a started session is ready for turns. */
export function readyEvent(started: {
  sessionId: string;
  agent: AgentFacts;
  selection: SelectionKeeper;
}): Extract<AdapterEvent, { type: "session.updated" }> {
  const event: Extract<AdapterEvent, { type: "session.updated" }> = {
    type: "session.updated",
    status: "ready",
    nativeSessionId: started.sessionId,
  };
  const model = started.selection.config.model?.current;
  if (model !== undefined) event.model = model;
  if (started.agent.version !== null) event.cliVersion = started.agent.version;
  return event;
}

/** The model, effort and mode a session should run, and what the agent last reported. */
export class SelectionKeeper {
  constructor(
    private current: SessionConfig,
    private desired: DesiredSelection,
    private mapping: ModeMapping,
    private dirty: boolean,
  ) {}

  get config(): SessionConfig {
    return this.current;
  }

  get level(): string | null {
    return this.mapping.level;
  }

  selectModel(model: ModelSelection): void {
    this.desired = { ...this.desired, model };
    this.dirty = true;
  }

  selectMode(mapping: ModeMapping): void {
    this.desired = { ...this.desired, sessionModes: mapping.sessionModes };
    this.mapping = mapping;
    this.dirty = true;
  }

  /** Sends the calls that bring the agent in line with the selection; a no-op when nothing changed. */
  async apply(
    call: (method: string, params: unknown) => Promise<unknown>,
    sessionId: string,
    log: Logger,
  ): Promise<void> {
    if (!this.dirty) return;
    this.current = await applySelection(call, sessionId, this.current, this.desired, log);
    this.dirty = false;
  }
}

/** Moves a session's model, effort and mode to `desired`, one native call at a time. */
export async function applySelection(
  call: (method: string, params: unknown) => Promise<unknown>,
  sessionId: string,
  config: SessionConfig,
  desired: DesiredSelection,
  log: Logger,
): Promise<SessionConfig> {
  const attempted = new Set<string>();
  let current = config;
  for (;;) {
    const next = nextConfigCall(current, desired, log);
    if (next === null) return current;
    const key = `${next.slot}=${next.value}`;
    if (attempted.has(key)) {
      log.warn("the agent did not apply a setting", { slot: next.slot, value: next.value });
      return current;
    }
    attempted.add(key);
    const result = await call(next.method, { sessionId, ...next.params });
    const options = ConfigOptionsResultSchema.safeParse(result);
    current =
      next.method === "session/set_config_option" && options.success
        ? mergeConfigOptions(current, options.data.configOptions)
        : withCurrent(current, next.slot, next.value);
  }
}

export function toAcpMcpServers(
  specs: McpServerSpec[] | undefined,
  flavor: AcpFlavor,
  agent: AgentFacts,
  log: Logger,
): unknown[] {
  const servers: unknown[] = [];
  for (const spec of specs ?? []) {
    if (spec.transport === "stdio") {
      servers.push({
        name: spec.name,
        command: spec.command,
        args: spec.args,
        env: pairs(spec.env),
      });
    } else if (agent.advertisesHttpMcp || flavor.acceptsUnadvertisedHttpMcp) {
      servers.push({ type: "http", name: spec.name, url: spec.url, headers: pairs(spec.headers) });
    } else {
      log.warn("skipping an HTTP MCP server the agent does not support", { name: spec.name });
    }
  }
  return servers;
}

function sessionRequest(
  input: HandshakeInput,
  agent: AgentFacts,
): { method: string; params: Record<string, unknown> } {
  const { options, flavor, log } = input;
  const base: Record<string, unknown> = {
    cwd: options.cwd,
    mcpServers: toAcpMcpServers(options.mcpServers, flavor, agent, log),
  };
  const append = options.systemPromptAppend;
  if (append !== undefined && append !== "") {
    const meta = flavor.systemPromptMeta(append, agent);
    if (meta === undefined) log.warn("the agent cannot append to its system prompt; ignoring it");
    else base._meta = meta;
  }
  const resume = options.resume;
  if (resume === undefined) return { method: "session/new", params: base };
  const params = { sessionId: resume.nativeSessionId, ...base };
  if (resume.fork) {
    if (!agent.canFork) throw new UnsupportedError("fork", input.profileId);
    return { method: "session/fork", params };
  }
  if (agent.canResume) return { method: "session/resume", params };
  if (agent.canLoad) return { method: "session/load", params };
  throw new UnsupportedError("resume", input.profileId);
}

async function send(
  request: RequestFn,
  method: string,
  params: unknown,
  timeoutMs: number,
): Promise<unknown> {
  try {
    return await request(method, params, timeoutMs);
  } catch (error) {
    if (error instanceof JsonRpcError) {
      const failure = failureForPromptError(error);
      throw new ProviderError(
        { ...failure, message: `${method} failed: ${failure.message}` },
        { cause: error },
      );
    }
    throw error;
  }
}

function providerFailure(message: string): ProviderError {
  return new ProviderError({ class: "provider_error", message, retryable: false });
}

function pairs(record: Record<string, string> | undefined): Array<{ name: string; value: string }> {
  return Object.entries(record ?? {}).map(([name, value]) => ({ name, value }));
}

/**
 * Turns whatever failed during startup into the ProviderError the caller sees: a process that
 * never started, a sign-in prompt on stdout, or a crash with its (redacted) stderr tail.
 */
export async function explainStartupFailure(
  error: unknown,
  context: { proc: CliProcess; authLinkSeen: boolean },
): Promise<Error> {
  const { proc } = context;
  const notStarted =
    proc.pid === -1
      ? await proc.exited.then(
          () => null,
          (reason: unknown) => reason,
        )
      : null;
  if (notStarted instanceof ProviderError) return notStarted;
  if (context.authLinkSeen) {
    return new ProviderError(
      {
        class: "auth",
        message: "the agent is waiting for you to sign in; use its own login command",
        retryable: false,
      },
      { cause: error },
    );
  }
  if (error instanceof ProviderError && error.failure.class === "transport_error") {
    const tail = redactedTail(proc.stderrTail(), STDERR_TAIL_CHARS);
    if (tail === "") return error;
    const message = failureText(`${error.failure.message}: ${tail}`);
    return new ProviderError({ ...error.failure, message }, { cause: error });
  }
  return error instanceof Error ? error : new Error(String(error));
}
