import {
  ProviderError,
  UnsupportedError,
  type AdapterEvent,
  type McpServerSpec,
  type OpenSessionOptions,
  type ProviderCapabilities,
} from "@chorus/core";

import { lostSessionFailure } from "@/domain/providers/lostSession.js";
import type { CliProcess } from "@/infrastructure/process/cliProcess.js";
import { JsonRpcError } from "@/infrastructure/process/jsonRpcPeer.js";
import {
  parseSessionConfig,
  type DesiredSelection,
} from "@/infrastructure/providers/acp/acpConfig.js";
import type { AcpFlavor, ModeMapping } from "@/infrastructure/providers/acp/acpFlavor.js";
import {
  InitializeResultSchema,
  SessionSetupSchema,
  readAgentFacts,
  type AgentFacts,
} from "@/infrastructure/providers/acp/acpMessages.js";
import { failureForPromptError } from "@/infrastructure/providers/acp/acpOutcome.js";
import { SelectionKeeper } from "@/infrastructure/providers/acp/acpSelection.js";
import { failureText, redactedTail } from "@/infrastructure/providers/acp/redact.js";
import type { Logger } from "@/lib/logger.js";

export type RequestFn = (method: string, params: unknown, timeoutMs: number) => Promise<unknown>;

interface HandshakeInput {
  request: RequestFn;
  flavor: AcpFlavor;
  options: OpenSessionOptions;
  mapping: ModeMapping;
  profileId: string;
  startupMs: number;
  requestMs: number;
  log: Logger;
}

interface HandshakeResult {
  agent: AgentFacts;
  sessionId: string;
  selection: SelectionKeeper;
  capabilities: ProviderCapabilities;
}

const STDERR_TAIL_CHARS = 1500;
const RESOURCE_NOT_FOUND = -32002;
const INTERNAL_ERROR = -32603;
const SESSION_NOT_FOUND = /\bsession not found\b/i;
const CLIENT_INFO = { title: "Chorus", version: "0.1.0" };

/** initialize, then session/new | resume | load | fork, then the stored model, effort and mode. */
export async function performHandshake(input: HandshakeInput): Promise<HandshakeResult> {
  const { request, flavor, options, log } = input;
  const initialized = await sendRequest(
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
  const refusal = flavor.refuseMode?.(agent, input.mapping) ?? null;
  if (refusal !== null) throw providerFailure(refusal);

  const { method, result } = await setUpSession(input, agent);
  const setupResult = SessionSetupSchema.safeParse(result);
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
    flavor.confirmSelection === true,
    flavor.effortPolicy,
  );
  await selection.apply((m, p) => sendRequest(request, m, p, input.requestMs), sessionId, log);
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

export function toAcpMcpServers(
  specs: McpServerSpec[] | undefined,
  flavor: AcpFlavor,
  agent: AgentFacts,
  log: Logger,
): unknown[] {
  const servers: unknown[] = [];
  for (const spec of specs ?? []) {
    if (spec.transport === "stdio") {
      if (!flavor.supportsStdioMcp) {
        log.warn(
          `skipping stdio MCP server "${spec.name}" because ${flavor.id} ignores stdio MCP servers`,
          { name: spec.name },
        );
        continue;
      }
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

/**
 * Opens the session. One the agent no longer has fails with the lost-session code; every other
 * refusal keeps its own. Antigravity answers a resume with "failed to read" both for a session that
 * is gone and for one it could not read just now, and only session/load tells the two apart.
 */
async function setUpSession(
  input: HandshakeInput,
  agent: AgentFacts,
): Promise<{ method: string; result: unknown }> {
  const { method, params } = sessionRequest(input, agent);
  const ask = async (name: string) => ({
    method: name,
    result: await sendRequest(input.request, name, params, input.startupMs),
  });
  try {
    return await ask(method);
  } catch (error) {
    if (input.options.resume === undefined || !(error instanceof ProviderError)) throw error;
    if (isSessionGone(error)) throw asLost(error);
    if (method !== "session/resume" || !agent.canLoad || !isAnswer(error, INTERNAL_ERROR)) {
      throw error;
    }
    try {
      return await ask("session/load");
    } catch (loadError) {
      throw isSessionGone(loadError) ? asLost(error) : error;
    }
  }
}

function isAnswer(error: ProviderError, code: number): boolean {
  return error.cause instanceof JsonRpcError && error.cause.code === code;
}

function isSessionGone(error: unknown): boolean {
  return (
    error instanceof ProviderError &&
    error.cause instanceof JsonRpcError &&
    (error.cause.code === RESOURCE_NOT_FOUND || SESSION_NOT_FOUND.test(error.cause.message))
  );
}

function asLost(error: ProviderError): ProviderError {
  return new ProviderError(lostSessionFailure(error.failure.message), { cause: error });
}

/** Sends one request; an error answer becomes a ProviderError that names the method. */
export async function sendRequest(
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
      const message = failureText(`${method} failed: ${failure.message}`);
      throw new ProviderError({ ...failure, message }, { cause: error });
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
 * never started, a sign-in prompt on stdout, or a crash with its (redacted) stderr tail. Signing
 * in is left to the CLI's own login command (docs/adr/008-acp-sign-in-and-agy-environment.md).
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
