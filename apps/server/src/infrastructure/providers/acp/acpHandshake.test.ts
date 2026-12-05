import {
  ProviderError,
  UnsupportedError,
  type McpServerSpec,
  type OpenSessionOptions,
} from "@chorus/core";
import { describe, expect, it } from "vitest";

import type { CliExit, CliProcess } from "@/infrastructure/process/cliProcess.js";
import { JsonRpcError } from "@/infrastructure/process/jsonRpcPeer.js";
import {
  EMPTY_CONFIG,
  parseSessionConfig,
  withCurrent,
} from "@/infrastructure/providers/acp/acpConfig.js";
import { genericFlavor, type ModeMapping } from "@/infrastructure/providers/acp/acpFlavor.js";
import {
  applySelection,
  SelectionKeeper,
  explainStartupFailure,
  performHandshake,
  readyEvent,
  toAcpMcpServers,
  type RequestFn,
} from "@/infrastructure/providers/acp/acpHandshake.js";
import { SessionSetupSchema, type AgentFacts } from "@/infrastructure/providers/acp/acpMessages.js";
import { agyFlavor } from "@/infrastructure/providers/acp/agyFlavor.js";
import { recordingLogger } from "@tests/support/loggers.js";

const AGY_INIT = {
  protocolVersion: 1,
  agentCapabilities: {
    loadSession: true,
    sessionCapabilities: { resume: {}, fork: {}, load: {} },
    _meta: { antigravity: { systemPrompt: { append: true } } },
  },
  agentInfo: { name: "Antigravity ACP Server", version: "1.5.25" },
};

function configOptions(current: { model: string; effort: string; mode: string }) {
  return [
    {
      id: "model",
      category: "model",
      currentValue: current.model,
      options: [{ value: "gemini-4-neon" }, { value: "claude-sonnet-5-5" }],
    },
    {
      id: "thought_level",
      category: "thought_level",
      currentValue: current.effort,
      options: [{ value: "low" }, { value: "high" }],
    },
    {
      id: "mode",
      category: "mode",
      currentValue: current.mode,
      options: [{ value: "default" }, { value: "auto" }],
    },
  ];
}

const START = { model: "gemini-4-neon", effort: "high", mode: "default" };

interface Sent {
  method: string;
  params: Record<string, unknown>;
}

/** An agent that answers like agy: the setup result first, then set_config_option echoes the list. */
function scriptedAgent(overrides: Record<string, unknown> = {}) {
  const sent: Sent[] = [];
  const state = { ...START };
  const request: RequestFn = (method, params) => {
    const record = (params ?? {}) as Record<string, unknown>;
    sent.push({ method, params: record });
    if (method === "initialize") return Promise.resolve(overrides.initialize ?? AGY_INIT);
    if (method.startsWith("session/") && method !== "session/set_config_option") {
      const failure = overrides[method];
      if (failure instanceof Error) return Promise.reject(failure);
      return Promise.resolve({ sessionId: "native-1", configOptions: configOptions(state) });
    }
    const slot =
      record.configId === "thought_level" ? "effort" : (record.configId as "model" | "mode");
    state[slot] = String(record.value);
    return Promise.resolve({ configOptions: configOptions(state) });
  };
  return { request, sent };
}

function options(overrides: Partial<OpenSessionOptions> = {}): OpenSessionOptions {
  return {
    cwd: "C:\\lab\\agy",
    model: { model: "claude-sonnet-5-5", effort: "low" },
    mode: "auto",
    ...overrides,
  };
}

const MAPPING: ModeMapping = { level: "request-review", sessionModes: ["auto", "default"] };

function handshake(
  agent: ReturnType<typeof scriptedAgent>,
  openOptions: OpenSessionOptions,
  flavor = agyFlavor,
) {
  const { logger } = recordingLogger();
  return performHandshake({
    request: agent.request,
    flavor,
    options: openOptions,
    mapping: MAPPING,
    profileId: "agy-main",
    startupMs: 1000,
    requestMs: 1000,
    log: logger,
  });
}

describe("performHandshake", () => {
  it("initialises with every client capability off, opens a session and applies the selection", async () => {
    const agent = scriptedAgent();
    const result = await handshake(agent, options());

    expect(agent.sent[0]).toEqual({
      method: "initialize",
      params: {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: { name: "chorus", title: "Chorus", version: "0.1.0" },
      },
    });
    expect(agent.sent[1]).toEqual({
      method: "session/new",
      params: { cwd: "C:\\lab\\agy", mcpServers: [] },
    });
    expect(agent.sent.slice(2).map((call) => [call.params.configId, call.params.value])).toEqual([
      ["model", "claude-sonnet-5-5"],
      ["thought_level", "low"],
      ["mode", "auto"],
    ]);
    expect(result.sessionId).toBe("native-1");
    expect(result.agent.version).toBe("1.5.25");
    expect(result.selection.config.model?.current).toBe("claude-sonnet-5-5");
    expect(result.capabilities.supportsResume).toBe(true);
  });

  it("appends the role prompt to session/new only when the agent advertised it", async () => {
    const withAppend = scriptedAgent();
    await handshake(withAppend, options({ systemPromptAppend: "Be brief." }));
    expect(withAppend.sent[1]?.params._meta).toEqual({
      antigravity: { systemPrompt: { append: "Be brief." } },
    });

    const without = scriptedAgent({ initialize: { protocolVersion: 1, agentCapabilities: {} } });
    await handshake(without, options({ systemPromptAppend: "Be brief." }));
    expect(without.sent[1]?.params._meta).toBeUndefined();
  });

  it("resumes with session/resume and re-applies the stored selection", async () => {
    const agent = scriptedAgent();
    await handshake(agent, options({ resume: { nativeSessionId: "native-1", fork: false } }));
    expect(agent.sent[1]).toMatchObject({
      method: "session/resume",
      params: { sessionId: "native-1", cwd: "C:\\lab\\agy" },
    });
    expect(agent.sent.some((call) => call.params.configId === "model")).toBe(true);
  });

  it("falls back to session/load when the agent has no resume", async () => {
    const agent = scriptedAgent({
      initialize: { agentCapabilities: { loadSession: true } },
    });
    await handshake(
      agent,
      options({ resume: { nativeSessionId: "native-1", fork: false } }),
      genericFlavor,
    );
    expect(agent.sent[1]?.method).toBe("session/load");
  });

  it("forks with session/fork, and refuses when the agent cannot fork", async () => {
    const agent = scriptedAgent();
    await handshake(agent, options({ resume: { nativeSessionId: "native-1", fork: true } }));
    expect(agent.sent[1]?.method).toBe("session/fork");

    const noFork = scriptedAgent({
      initialize: { agentCapabilities: { sessionCapabilities: { resume: {} } } },
    });
    await expect(
      handshake(noFork, options({ resume: { nativeSessionId: "native-1", fork: true } })),
    ).rejects.toThrow(UnsupportedError);
  });

  it("refuses to resume when the agent can neither resume nor load", async () => {
    const agent = scriptedAgent({ initialize: { agentCapabilities: {} } });
    await expect(
      handshake(agent, options({ resume: { nativeSessionId: "native-1", fork: false } })),
    ).rejects.toThrow(UnsupportedError);
  });

  it("wraps an agent error in a ProviderError that names the method", async () => {
    const agent = scriptedAgent({
      "session/resume": new JsonRpcError(-32603, "Failed to read session native-1"),
    });
    const failure = await handshake(
      agent,
      options({ resume: { nativeSessionId: "native-1", fork: false } }),
    ).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ProviderError);
    expect((failure as ProviderError).failure.message).toContain("session/resume failed");
  });

  it("rejects an unreadable initialize result", async () => {
    const agent = scriptedAgent({ initialize: "garbage" });
    await expect(handshake(agent, options())).rejects.toThrow(/unreadable initialize/);
  });
});

describe("readyEvent", () => {
  it("reports the native session id, the running model and the agent version", async () => {
    const result = await handshake(scriptedAgent(), options());
    expect(readyEvent(result)).toEqual({
      type: "session.updated",
      status: "ready",
      nativeSessionId: "native-1",
      model: "claude-sonnet-5-5",
      cliVersion: "1.5.25",
    });
  });

  it("leaves out the model and version the agent did not report", async () => {
    const agent = scriptedAgent({ initialize: { protocolVersion: 1, agentCapabilities: {} } });
    const result = await handshake(agent, options());
    const event = readyEvent({
      ...result,
      selection: new SelectionKeeper(
        EMPTY_CONFIG,
        { model: { model: "x" }, sessionModes: null },
        MAPPING,
        false,
      ),
    });
    expect(event).toEqual({
      type: "session.updated",
      status: "ready",
      nativeSessionId: "native-1",
    });
  });
});

describe("toAcpMcpServers", () => {
  const http: McpServerSpec = {
    name: "chorus",
    transport: "http",
    url: "http://127.0.0.1:7/mcp",
    headers: { Authorization: "Bearer x" },
  };
  const stdio: McpServerSpec = {
    name: "local",
    transport: "stdio",
    command: "node",
    args: ["srv.js"],
    env: { A: "1" },
  };
  const agent: AgentFacts = {
    name: null,
    version: null,
    canResume: true,
    canLoad: true,
    canFork: true,
    acceptsImages: false,
    advertisesHttpMcp: false,
    advertisesSystemPromptAppend: false,
  };

  it("builds the ACP shapes for http and stdio servers", () => {
    const { logger } = recordingLogger();
    expect(toAcpMcpServers([http, stdio], agyFlavor, agent, logger)).toEqual([
      {
        type: "http",
        name: "chorus",
        url: "http://127.0.0.1:7/mcp",
        headers: [{ name: "Authorization", value: "Bearer x" }],
      },
      { name: "local", command: "node", args: ["srv.js"], env: [{ name: "A", value: "1" }] },
    ]);
  });

  it("skips an http server the agent does not advertise unless the flavor knows better", () => {
    const quiet = recordingLogger();
    expect(toAcpMcpServers([http], genericFlavor, agent, quiet.logger)).toEqual([]);
    expect(quiet.entries[0]?.level).toBe("warn");
    expect(
      toAcpMcpServers([http], genericFlavor, { ...agent, advertisesHttpMcp: true }, quiet.logger),
    ).toHaveLength(1);
  });

  it("sends an empty list when there are no servers", () => {
    expect(toAcpMcpServers(undefined, agyFlavor, agent, recordingLogger().logger)).toEqual([]);
  });
});

describe("applySelection", () => {
  it("stops, with a warning, when the agent does not apply a change", async () => {
    const { logger, entries } = recordingLogger();
    const config = parseSessionConfig(
      SessionSetupSchema.parse({ configOptions: configOptions(START) }),
    );
    const calls: string[] = [];
    const stubborn = (method: string, params: unknown) => {
      calls.push(`${method} ${JSON.stringify(params)}`);
      return Promise.resolve({ configOptions: configOptions(START) });
    };
    const result = await applySelection(
      stubborn,
      "s1",
      config,
      { model: { model: "claude-sonnet-5-5" }, sessionModes: null },
      logger,
    );
    expect(calls).toHaveLength(1);
    expect(result.model?.current).toBe("gemini-4-neon");
    expect(entries.map((entry) => entry.message)).toEqual(["the agent did not apply a setting"]);
  });

  it("records a legacy change locally because set_model answers with an empty result", async () => {
    const config = parseSessionConfig(
      SessionSetupSchema.parse({
        models: { currentModelId: "a", availableModels: [{ modelId: "a" }, { modelId: "b" }] },
      }),
    );
    const result = await applySelection(
      () => Promise.resolve({}),
      "s1",
      config,
      { model: { model: "b" }, sessionModes: null },
      recordingLogger().logger,
    );
    expect(result.model?.current).toBe("b");
    expect(withCurrent(config, "model", "b")).toEqual(result);
  });
});

describe("explainStartupFailure", () => {
  function fakeProcess(overrides: Partial<CliProcess> & { tail?: string }): CliProcess {
    return {
      pid: 123,
      lines: (async function* () {})(),
      write: () => undefined,
      closeStdin: () => undefined,
      stderrTail: () => overrides.tail ?? "",
      exited: new Promise<CliExit>(() => undefined),
      terminate: () => Promise.resolve({ code: 0, signal: null }),
      ...overrides,
    };
  }

  const transport = new ProviderError({
    class: "transport_error",
    message: "initialize failed: the process ended",
    retryable: true,
  });

  it("returns the launch failure of a process that never started", async () => {
    const launch = new ProviderError({
      class: "transport_error",
      message: "could not start agy",
      retryable: false,
    });
    const proc = fakeProcess({ pid: -1, exited: Promise.reject(launch) });
    await expect(explainStartupFailure(transport, { proc, authLinkSeen: false })).resolves.toBe(
      launch,
    );
  });

  it("calls a printed sign-in link an auth failure", async () => {
    const proc = fakeProcess({});
    const failure = await explainStartupFailure(transport, { proc, authLinkSeen: true });
    expect(failure).toBeInstanceOf(ProviderError);
    expect((failure as ProviderError).failure.class).toBe("auth");
  });

  it("adds the redacted stderr tail to a transport failure", async () => {
    const proc = fakeProcess({ tail: "panic: boom api_key=sk-abcdef0123456789abcdef\n" });
    const failure = (await explainStartupFailure(transport, {
      proc,
      authLinkSeen: false,
    })) as ProviderError;
    expect(failure.failure.message).toContain("panic: boom");
    expect(failure.failure.message).not.toContain("sk-abcdef");
  });

  it("passes any other error through", async () => {
    const proc = fakeProcess({});
    const other = new Error("odd");
    await expect(explainStartupFailure(other, { proc, authLinkSeen: false })).resolves.toBe(other);
  });
});
