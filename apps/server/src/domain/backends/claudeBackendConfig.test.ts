import { ValidationError } from "@chorus/core";
import { describe, expect, it } from "vitest";

import {
  applyClaudeCustomProvider,
  applyClaudeOfficialAccount,
  inspectClaudeConfig,
} from "./claudeBackendConfig.js";
import type { Backend } from "./backendModel.js";

const SAMPLE_PROFILE: Backend = {
  id: "prof-1",
  cliId: "claude",
  name: "Custom Proxy",
  baseUrl: "https://proxy.example.com",
  modelName: "deepseek-r1",
  authToken: "sk-custom-secret",
  maxContextLength: 128000,
  claudeAuthMode: "auth_token",
  createdAt: "2026-11-30T00:00:00.000Z",
  updatedAt: "2026-11-30T00:00:00.000Z",
};

describe("claudeConfig", () => {
  it("applies custom provider while preserving unrelated settings and hooks", () => {
    const original = JSON.stringify(
      {
        theme: "dark",
        model: "claude-opus-5-5",
        env: {
          CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: "1",
        },
        hooks: { SessionStart: [{ matcher: "*" }] },
        enabledPlugins: { "github@anthropic-plugin-directory": true },
      },
      null,
      2,
    );

    const patched = applyClaudeCustomProvider(original, SAMPLE_PROFILE, false);
    expect(patched.capturedOfficialModel).toBe("claude-opus-5-5");

    const parsed = JSON.parse(patched.content) as Record<string, unknown>;
    expect(parsed.theme).toBe("dark");
    expect(parsed.model).toBe("deepseek-r1");
    expect(parsed.hooks).toEqual({ SessionStart: [{ matcher: "*" }] });
    expect(parsed.enabledPlugins).toEqual({ "github@anthropic-plugin-directory": true });
    expect(parsed.env).toEqual({
      CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: "1",
      ANTHROPIC_BASE_URL: "https://proxy.example.com",
      ANTHROPIC_AUTH_TOKEN: "sk-custom-secret",
      ANTHROPIC_MODEL: "deepseek-r1",
      CLAUDE_CODE_MAX_CONTEXT_TOKENS: "128000",
    });

    const inspected = inspectClaudeConfig(patched.content);
    expect(inspected).toEqual({
      hasCustomProvider: true,
      baseUrl: "https://proxy.example.com",
      model: "deepseek-r1",
      maxContextLength: 128000,
    });
  });

  it("switches to api_key mode and clears ANTHROPIC_AUTH_TOKEN", () => {
    const initial = applyClaudeCustomProvider(null, SAMPLE_PROFILE, false).content;
    const apiKeyProfile: Backend = {
      ...SAMPLE_PROFILE,
      claudeAuthMode: "api_key",
      maxContextLength: null,
    };

    const next = applyClaudeCustomProvider(initial, apiKeyProfile, true);
    expect(next.capturedOfficialModel).toBeUndefined();
    const parsed = JSON.parse(next.content) as { env: Record<string, string> };
    expect(parsed.env.ANTHROPIC_API_KEY).toBe("sk-custom-secret");
    expect(parsed.env.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
    expect(parsed.env.CLAUDE_CODE_MAX_CONTEXT_TOKENS).toBeUndefined();
  });

  it("restores official Claude account settings without touching user env vars or plugins", () => {
    const original = JSON.stringify({
      model: "claude-sonnet-5-5",
      env: { CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: "1" },
      permissions: { allow: ["Bash"] },
    });
    const custom = applyClaudeCustomProvider(original, SAMPLE_PROFILE, false);
    const restored = applyClaudeOfficialAccount(custom.content, custom.capturedOfficialModel);

    const parsed = JSON.parse(restored) as Record<string, unknown>;
    expect(parsed.model).toBe("claude-sonnet-5-5");
    expect(parsed.permissions).toEqual({ allow: ["Bash"] });
    expect(parsed.env).toEqual({ CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: "1" });
    expect(inspectClaudeConfig(restored).hasCustomProvider).toBe(false);
  });

  it("keeps unknown keys when a backend is applied to CRLF settings", () => {
    const original = '{\r\n  "theme": "dark",\r\n  "hooks": {"x": 1}\r\n}\r\n';
    const patched = applyClaudeCustomProvider(original, SAMPLE_PROFILE, false);

    const parsed = JSON.parse(patched.content) as Record<string, unknown>;
    expect(parsed.hooks).toEqual({ x: 1 });
  });

  it("never puts a token from an unreadable settings file into the error", () => {
    const unreadable = 'sk-live-token-1234 {"env": {"ANTHROPIC_AUTH_TOKEN": "sk-live-token-1234"}}';
    const failures: unknown[] = [];
    for (const attempt of [
      () => applyClaudeCustomProvider(unreadable, SAMPLE_PROFILE, false),
      () => applyClaudeOfficialAccount(unreadable, undefined),
    ]) {
      try {
        attempt();
      } catch (error) {
        failures.push(error);
      }
    }

    expect(failures).toHaveLength(2);
    for (const failure of failures) {
      expect(failure).toBeInstanceOf(ValidationError);
      const message = (failure as Error).message;
      expect(message).toBe("Claude settings.json is not valid JSON");
      expect(message).not.toContain("sk-live");
    }
  });
});
