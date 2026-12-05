import { describe, expect, it } from "vitest";

import {
  InitializeResultSchema,
  PermissionRequestSchema,
  PromptResultSchema,
  SessionSetupSchema,
  ToolCallRecordSchema,
  readAgentFacts,
} from "@/infrastructure/providers/acp/acpMessages.js";

function facts(raw: unknown) {
  return readAgentFacts(InitializeResultSchema.parse(raw));
}

describe("readAgentFacts", () => {
  it("reads agy's capabilities, ignoring the duplicate snake_case keys", () => {
    expect(
      facts({
        protocolVersion: 1,
        agentCapabilities: {
          loadSession: true,
          load_session: true,
          promptCapabilities: { image: true, audio: false, embeddedContext: true },
          sessionCapabilities: { resume: {}, close: {}, load: {}, list: {}, fork: {} },
          session_capabilities: { resume: {} },
          _meta: { antigravity: { tier: true, systemPrompt: { append: true } } },
        },
        agentInfo: { name: "Antigravity ACP Server", version: "1.5.25" },
      }),
    ).toEqual({
      name: "Antigravity ACP Server",
      version: "1.5.25",
      canResume: true,
      canLoad: true,
      canFork: true,
      acceptsImages: true,
      advertisesHttpMcp: false,
      advertisesSystemPromptAppend: true,
    });
  });

  it("reads opencode's capabilities, which advertise http MCP but no system prompt append", () => {
    expect(
      facts({
        protocolVersion: 1,
        agentCapabilities: {
          loadSession: true,
          mcpCapabilities: { http: true, sse: false },
          promptCapabilities: { embeddedContext: true, image: true },
          sessionCapabilities: { close: {}, delete: {}, fork: {}, list: {}, resume: {} },
          _meta: { "opencode/child-session-updates": true },
        },
        agentInfo: { name: "OpenCode", version: "2.4.5" },
      }),
    ).toMatchObject({
      canResume: true,
      canFork: true,
      advertisesHttpMcp: true,
      advertisesSystemPromptAppend: false,
    });
  });

  it("assumes nothing when the agent says nothing", () => {
    expect(facts({})).toEqual({
      name: null,
      version: null,
      canResume: false,
      canLoad: false,
      canFork: false,
      acceptsImages: false,
      advertisesHttpMcp: false,
      advertisesSystemPromptAppend: false,
    });
  });

  it("treats a load capability object as loadSession", () => {
    expect(facts({ agentCapabilities: { sessionCapabilities: { load: {} } } }).canLoad).toBe(true);
  });

  it("does not take a systemPrompt object without append: true as support", () => {
    const raw = {
      agentCapabilities: { _meta: { antigravity: { systemPrompt: { append: false } } } },
    };
    expect(facts(raw).advertisesSystemPromptAppend).toBe(false);
  });
});

describe("wire schemas", () => {
  it("keeps unknown keys on a tool call", () => {
    const record = ToolCallRecordSchema.parse({
      toolCallId: "t1",
      name: "write_file",
      args: { Path: "a" },
      status: "in_progress",
    });
    expect(record).toMatchObject({ toolCallId: "t1", name: "write_file", args: { Path: "a" } });
  });

  it("requires a stop reason on a prompt result and tolerates a missing usage block", () => {
    expect(PromptResultSchema.parse({ stopReason: "end_turn" }).usage).toBeUndefined();
    expect(PromptResultSchema.safeParse({}).success).toBe(false);
  });

  it("parses a permission request with its offered options", () => {
    const parsed = PermissionRequestSchema.parse({
      sessionId: "s",
      toolCall: { toolCallId: "t" },
      options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
    });
    expect(parsed.options).toHaveLength(1);
  });

  it("accepts a session setup result without any config", () => {
    expect(SessionSetupSchema.parse({ sessionId: "abc" }).configOptions).toBeUndefined();
  });
});
