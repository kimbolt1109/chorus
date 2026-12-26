import {
  ProviderError,
  UnsupportedError,
  type McpServerSpec,
  type OpenSessionOptions,
} from "@chorus/core";
import { describe, expect, it } from "vitest";

import { JsonRpcError } from "@/infrastructure/process/jsonRpcPeer.js";
import { EMPTY_CONFIG } from "@/infrastructure/providers/acp/acpConfig.js";
import { genericFlavor, type ModeMapping } from "@/infrastructure/providers/acp/acpFlavor.js";
import {
  performHandshake,
  readyEvent,
  toAcpMcpServers,
  type RequestFn,
} from "@/infrastructure/providers/acp/acpHandshake.js";
import type { AgentFacts } from "@/infrastructure/providers/acp/acpMessages.js";
import { SelectionKeeper } from "@/infrastructure/providers/acp/acpSelection.js";
import { agyFlavor } from "@/infrastructure/providers/acp/agyFlavor.js";
import { opencodeFlavor } from "@/infrastructure/providers/acp/opencodeFlavor.js";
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

  describe("when the agent no longer has the session", () => {
    const UNREADABLE = new JsonRpcError(
      -32603,
      "Failed to read session native-1; retry, or load it with session/load",
    );
    const GONE = new JsonRpcError(-32002, "Session not found: native-1");
    const resume = { nativeSessionId: "native-1", fork: false };
    const failureOf = async (attempt: Promise<unknown>) => {
      const error: unknown = await attempt.catch((reason: unknown) => reason);
      expect(error).toBeInstanceOf(ProviderError);
      return (error as ProviderError).failure;
    };

    it.each([
      ["session/resume", { ...resume }, AGY_INIT],
      ["session/fork", { ...resume, fork: true }, AGY_INIT],
      ["session/load", { ...resume }, { agentCapabilities: { loadSession: true } }],
    ])("reports it as lost from %s, with OpenCode's words", async (method, target, initialize) => {
      const agent = scriptedAgent({
        initialize,
        [method]: new JsonRpcError(-32602, "Invalid params: session not found: native-1"),
      });
      const failure = await failureOf(handshake(agent, options({ resume: target }), genericFlavor));
      expect(failure).toMatchObject({
        class: "validation_error",
        code: "resume_target_not_found",
        message: `${method} failed: Invalid params: session not found: native-1`,
      });
    });

    it("asks session/load once when a session cannot be read, and keeps it when that works", async () => {
      const agent = scriptedAgent({ "session/resume": UNREADABLE });
      const result = await handshake(agent, options({ resume }));

      expect(agent.sent.slice(1, 3)).toMatchObject([
        { method: "session/resume", params: { sessionId: "native-1" } },
        { method: "session/load", params: { sessionId: "native-1", cwd: "C:\\lab\\agy" } },
      ]);
      expect(result.sessionId).toBe("native-1");
    });

    it("reports it as lost only when session/load does not find it either", async () => {
      const lost = scriptedAgent({ "session/resume": UNREADABLE, "session/load": GONE });
      expect(await failureOf(handshake(lost, options({ resume })))).toMatchObject({
        code: "resume_target_not_found",
        message: expect.stringContaining("Failed to read session native-1") as string,
      });

      const locked = scriptedAgent({
        "session/resume": UNREADABLE,
        "session/load": new JsonRpcError(-32603, "The session file is locked"),
      });
      const failure = await failureOf(handshake(locked, options({ resume })));
      expect(failure).toMatchObject({ class: "provider_error", code: "-32603" });
      expect(failure.message).toContain("Failed to read session native-1");
      expect(locked.sent.filter(({ method }) => method === "session/load")).toHaveLength(1);
    });

    it("keeps every other refusal as it is, so that a sign-in problem never drops a session", async () => {
      const signedOut = scriptedAgent({
        "session/resume": new JsonRpcError(-32000, "Authentication required"),
      });
      expect(await failureOf(handshake(signedOut, options({ resume })))).toMatchObject({
        class: "auth",
        code: "-32000",
      });
      expect(signedOut.sent.some(({ method }) => method === "session/load")).toBe(false);

      const blank = scriptedAgent({ "session/new": GONE });
      expect(await failureOf(handshake(blank, options()))).toMatchObject({ code: "-32002" });
    });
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
      "session/load": new JsonRpcError(-32603, "Failed to read session native-1"),
    });
    const failure = await handshake(
      agent,
      options({ resume: { nativeSessionId: "native-1", fork: false } }),
    ).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ProviderError);
    expect((failure as ProviderError).failure.message).toContain("session/resume failed");
  });

  it("keeps the failure message within the limit when the agent sends a huge error", async () => {
    const agent = scriptedAgent({
      "session/new": new JsonRpcError(-32603, "boom ".repeat(5000)),
    });
    const failure = await handshake(agent, options()).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ProviderError);
    const { message } = (failure as ProviderError).failure;
    expect(message.startsWith("session/new failed: boom")).toBe(true);
    expect(message.length).toBeLessThanOrEqual(4096);
  });

  it("rejects an unreadable initialize result", async () => {
    const agent = scriptedAgent({ initialize: "garbage" });
    await expect(handshake(agent, options())).rejects.toThrow(/unreadable initialize/);
  });
});

describe("performHandshake when the agent already reports the requested model and mode", () => {
  const already = options({ model: { model: "gemini-4-neon", effort: "high" }, mode: "ask" });
  const matching: ModeMapping = { level: null, sessionModes: ["default"] };

  function open(flavor: typeof agyFlavor | typeof opencodeFlavor) {
    const agent = scriptedAgent();
    const { logger } = recordingLogger();
    const result = performHandshake({
      request: agent.request,
      flavor,
      options: already,
      mapping: matching,
      profileId: "p",
      startupMs: 1000,
      requestMs: 1000,
      log: logger,
    });
    return { agent, result };
  }

  it("sends the model and the mode anyway for a flavor that confirms its selection", async () => {
    const { agent, result } = open(opencodeFlavor);
    await result;
    expect(agent.sent.slice(2).map((call) => [call.params.configId, call.params.value])).toEqual([
      ["model", "gemini-4-neon"],
      ["mode", "default"],
    ]);
  });

  it("sends nothing for a flavor that trusts the value the agent reports", async () => {
    const { agent, result } = open(agyFlavor);
    await result;
    expect(agent.sent.map((call) => call.method)).toEqual(["initialize", "session/new"]);
  });
});

describe("performHandshake with a flavor that refuses a mode", () => {
  const READ_ONLY: ModeMapping = { level: "read-only", sessionModes: ["default"], readOnly: true };
  const opencodeInit = (version: string) => ({
    ...AGY_INIT,
    agentInfo: { name: "OpenCode", version },
  });

  function open(version: string, mapping: ModeMapping) {
    const agent = scriptedAgent({ initialize: opencodeInit(version) });
    const { logger } = recordingLogger();
    const result = performHandshake({
      request: agent.request,
      flavor: opencodeFlavor,
      options: options({ mode: "plan" }),
      mapping,
      profileId: "opencode",
      startupMs: 1000,
      requestMs: 1000,
      log: logger,
    });
    return { agent, result };
  }

  it("stops after initialize, without opening a session, on an OpenCode too old for read-only", async () => {
    const { agent, result } = open("2.4.5", READ_ONLY);
    const failure = await result.catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ProviderError);
    expect((failure as ProviderError).failure).toMatchObject({
      class: "provider_error",
      retryable: false,
      message: expect.stringContaining("read-only mode needs OpenCode 2.4.6 or newer"),
    });
    expect(agent.sent.map((call) => call.method)).toEqual(["initialize"]);
  });

  it("opens a read-only session on an OpenCode that is new enough", async () => {
    const { agent, result } = open("2.4.6", READ_ONLY);
    await result;
    expect(agent.sent.map((call) => call.method)).toContain("session/new");
  });

  it("opens an automatic session on the same old OpenCode", async () => {
    const { agent, result } = open("2.4.5", { level: null, sessionModes: ["build"] });
    await result.catch(() => undefined);
    expect(agent.sent.map((call) => call.method)).toContain("session/new");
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

  it("builds the ACP shapes for http and stdio servers on a flavor that supports both", () => {
    const { logger } = recordingLogger();
    expect(
      toAcpMcpServers([http, stdio], genericFlavor, { ...agent, advertisesHttpMcp: true }, logger),
    ).toEqual([
      {
        type: "http",
        name: "chorus",
        url: "http://127.0.0.1:7/mcp",
        headers: [{ name: "Authorization", value: "Bearer x" }],
      },
      { name: "local", command: "node", args: ["srv.js"], env: [{ name: "A", value: "1" }] },
    ]);
  });

  it("passes only http servers to agy, dropping stdio servers with a warning naming each", () => {
    const { logger, entries } = recordingLogger();
    const secondStdio: McpServerSpec = {
      name: "extra-stdio",
      transport: "stdio",
      command: "node",
      args: ["other.js"],
    };
    expect(toAcpMcpServers([http, stdio, secondStdio], agyFlavor, agent, logger)).toEqual([
      {
        type: "http",
        name: "chorus",
        url: "http://127.0.0.1:7/mcp",
        headers: [{ name: "Authorization", value: "Bearer x" }],
      },
    ]);
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({ level: "warn", fields: { name: "local" } });
    expect(entries[0]?.message).toContain("local");
    expect(entries[1]).toMatchObject({ level: "warn", fields: { name: "extra-stdio" } });
    expect(entries[1]?.message).toContain("extra-stdio");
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
