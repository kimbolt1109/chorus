import { describe, expect, it } from "vitest";

import {
  applyCodexCustomProvider,
  applyCodexOfficialAccount,
  inspectCodexConfig,
} from "./codexBackendConfig.js";
import type { Backend } from "./backendModel.js";

const SAMPLE_TOML = `model = "gpt-5.4"
model_reasoning_effort = "high"

[windows]
sandbox = "workspace-write"

[projects.'c:\\side projects\\api']
trust_level = "trusted"

[mcp_servers.codegraph]
command = "codegraph"
`;

const SAMPLE_PROFILE: Backend = {
  id: "openrouter-1",
  cliId: "codex",
  name: "OpenRouter Gateway",
  baseUrl: "https://openrouter.ai/api/v1",
  modelName: "openai/gpt-5.4",
  authToken: "sk-or-test-999",
  maxContextLength: 256000,
  codexWireApi: "chat",
  createdAt: "2026-11-30T00:00:00.000Z",
  updatedAt: "2026-11-30T00:00:00.000Z",
};

describe("codexConfig", () => {
  it("applies a custom provider while preserving unrelated TOML sections verbatim", () => {
    const patched = applyCodexCustomProvider(SAMPLE_TOML, SAMPLE_PROFILE, false);
    expect(patched.capturedOfficialModel).toBe("gpt-5.4");
    expect(patched.providerKey).toBe("switchboard_openrouter-1");

    expect(patched.content).toContain('model = "openai/gpt-5.4"');
    expect(patched.content).toContain('model_provider = "switchboard_openrouter-1"');
    expect(patched.content).toContain("model_context_window = 256000");
    expect(patched.content).toContain('model_reasoning_effort = "high"');
    expect(patched.content).toContain("[projects.'c:\\side projects\\api']");
    expect(patched.content).toContain("[mcp_servers.codegraph]");
    expect(patched.content).toContain("[model_providers.switchboard_openrouter-1]");
    expect(patched.content).toContain('base_url = "https://openrouter.ai/api/v1"');
    expect(patched.content).toContain('experimental_bearer_token = "sk-or-test-999"');
    expect(patched.content).toContain('wire_api = "chat"');

    expect(inspectCodexConfig(patched.content)).toEqual({
      model: "openai/gpt-5.4",
      modelProvider: "switchboard_openrouter-1",
      modelContextWindow: 256000,
    });
  });

  it("replaces previous switchboard provider block when switching custom providers", () => {
    const first = applyCodexCustomProvider(SAMPLE_TOML, SAMPLE_PROFILE, false);
    const secondProfile: Backend = {
      ...SAMPLE_PROFILE,
      id: "local-vllm",
      name: "Local vLLM",
      modelName: "qwen3-coder",
      maxContextLength: null,
      codexWireApi: "responses",
    };

    const second = applyCodexCustomProvider(first.content, secondProfile, true);
    expect(second.capturedOfficialModel).toBeUndefined();
    expect(second.content).not.toContain("switchboard_openrouter-1");
    expect(second.content).not.toContain("model_context_window");
    expect(second.content).toContain("[model_providers.switchboard_local-vllm]");
    expect(second.content).toContain('wire_api = "responses"');
  });

  it("restores ChatGPT official config and removes switchboard tables", () => {
    const custom = applyCodexCustomProvider(SAMPLE_TOML, SAMPLE_PROFILE, false);
    const restored = applyCodexOfficialAccount(custom.content, custom.capturedOfficialModel);

    expect(restored).toContain('model = "gpt-5.4"');
    expect(restored).not.toContain("model_provider");
    expect(restored).not.toContain("model_context_window");
    expect(restored).not.toContain("switchboard_openrouter-1");
    expect(restored).toContain("[mcp_servers.codegraph]");
    expect(inspectCodexConfig(restored)).toEqual({
      model: "gpt-5.4",
      modelProvider: null,
      modelContextWindow: null,
    });
  });
});
