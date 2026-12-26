import { ValidationError } from "@chorus/core";
import { describe, expect, it } from "vitest";

import {
  applyClaudeCustomProvider,
  applyClaudeOfficialAccount,
  inspectClaudeConfig,
  isClaudeOnBackend,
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

  it("puts back every value the backend replaced", () => {
    const original = {
      model: "opus",
      env: {
        KEEP_ME: "1",
        ANTHROPIC_BASE_URL: "https://corp.example.test",
        ANTHROPIC_API_KEY: "sk-owner",
        ANTHROPIC_MODEL: "claude-opus-5-5",
        CLAUDE_CODE_MAX_CONTEXT_TOKENS: "500000",
      },
    };
    const custom = applyClaudeCustomProvider(JSON.stringify(original), SAMPLE_PROFILE, false);

    const restored = applyClaudeOfficialAccount(custom.content, custom.capturedOfficialModel, {
      env: custom.capturedOfficialEnv,
      written: SAMPLE_PROFILE,
    });

    expect(JSON.parse(restored)).toEqual(original);
  });

  it("without saved values removes only what the backend wrote", () => {
    const settings = {
      model: "deepseek-r1",
      env: {
        ANTHROPIC_BASE_URL: "https://proxy.example.com/",
        ANTHROPIC_AUTH_TOKEN: "sk-custom-secret",
        ANTHROPIC_MODEL: "my-own-choice",
        CLAUDE_CODE_MAX_CONTEXT_TOKENS: "64000",
      },
    };

    const restored = applyClaudeOfficialAccount(JSON.stringify(settings), undefined, {
      written: SAMPLE_PROFILE,
    });

    expect(JSON.parse(restored)).toEqual({
      env: { ANTHROPIC_MODEL: "my-own-choice", CLAUDE_CODE_MAX_CONTEXT_TOKENS: "64000" },
    });
  });

  describe("when the settings changed while the backend was in use", () => {
    const OWN = {
      model: "opus",
      env: { ANTHROPIC_BASE_URL: "https://corp.example.test", ANTHROPIC_API_KEY: "sk-owner" },
    };

    /** Switches `original` to the backend, lets `edit` change the file, and goes back. */
    function restoreAfter(
      original: Record<string, unknown>,
      edit: (settings: { model?: string; env: Record<string, string> }) => void,
    ): unknown {
      const custom = applyClaudeCustomProvider(JSON.stringify(original), SAMPLE_PROFILE, false);
      const settings = JSON.parse(custom.content) as {
        model?: string;
        env: Record<string, string>;
      };
      edit(settings);
      return JSON.parse(
        applyClaudeOfficialAccount(JSON.stringify(settings), custom.capturedOfficialModel, {
          env: custom.capturedOfficialEnv,
          written: SAMPLE_PROFILE,
        }),
      );
    }

    it("keeps a gateway the owner set by hand, with its key alone", () => {
      const restored = restoreAfter(OWN, ({ env }) => {
        env.ANTHROPIC_BASE_URL = "https://new.example.test";
        env.ANTHROPIC_AUTH_TOKEN = "sk-new";
      });

      expect(restored).toEqual({
        model: "opus",
        env: { ANTHROPIC_BASE_URL: "https://new.example.test", ANTHROPIC_AUTH_TOKEN: "sk-new" },
      });
    });

    it.each([
      ["another address", "https://proxy.example.com/anthropic"],
      ["another host", "https://elsewhere.example.test"],
    ])("never puts the owner's key next to %s", (_what, address) => {
      const restored = restoreAfter(OWN, ({ env }) => {
        env.ANTHROPIC_BASE_URL = address;
      });

      expect(JSON.stringify(restored)).not.toContain("sk-owner");
      expect(restored).toMatchObject({ env: { ANTHROPIC_BASE_URL: address } });
    });

    it("puts the address and the key back together when the address was taken out", () => {
      const restored = restoreAfter(OWN, ({ env }) => {
        delete env.ANTHROPIC_BASE_URL;
      });

      expect(restored).toEqual(OWN);
    });

    it.each([
      ["with settings of its own", OWN],
      ["without any", { model: "opus" }],
    ])("does not keep a model picked for the backend, for an owner %s", (_what, original) => {
      const restored = restoreAfter(original, (settings) => {
        settings.model = "deepseek-r1-lite";
        settings.env.ANTHROPIC_MODEL = "deepseek-r1-lite";
        settings.env.CLAUDE_CODE_MAX_CONTEXT_TOKENS = "64000";
      });

      expect(restored).toEqual(original);
    });

    it("keeps a model picked together with another address", () => {
      const restored = restoreAfter(OWN, (settings) => {
        settings.model = "glm-5";
        settings.env.ANTHROPIC_MODEL = "glm-5";
        settings.env.ANTHROPIC_BASE_URL = "https://new.example.test";
      });

      expect(restored).toMatchObject({ model: "glm-5", env: { ANTHROPIC_MODEL: "glm-5" } });
    });
  });

  it("tells a file that is on the backend from one that names another address", () => {
    const at = (address: string | undefined) =>
      JSON.stringify({ env: address === undefined ? {} : { ANTHROPIC_BASE_URL: address } });

    expect(isClaudeOnBackend(at("https://proxy.example.com/"), SAMPLE_PROFILE)).toBe(true);
    expect(isClaudeOnBackend(at(undefined), SAMPLE_PROFILE)).toBe(true);
    expect(isClaudeOnBackend(null, SAMPLE_PROFILE)).toBe(true);
    expect(isClaudeOnBackend(at("https://elsewhere.example.test"), null)).toBe(true);
    expect(isClaudeOnBackend(at("https://elsewhere.example.test"), SAMPLE_PROFILE)).toBe(false);
  });
});
