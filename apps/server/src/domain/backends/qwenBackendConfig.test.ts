import { ValidationError } from "@chorus/core";
import { describe, expect, it } from "vitest";

import type { Backend } from "./backendModel.js";
import {
  applyQwenCustomProvider,
  applyQwenOfficialAccount,
  inspectQwenConfig,
} from "./qwenBackendConfig.js";

const SAMPLE_PROFILE: Backend = {
  id: "bailian-custom",
  cliId: "qwen",
  name: "Bailian Coding",
  baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
  modelName: "qwen3-coder-plus",
  authToken: "sk-qwen-secret",
  maxContextLength: 262144,
  qwenProtocol: "openai",
  qwenAuthType: "bearer",
  createdAt: "2026-11-30T00:00:00.000Z",
  updatedAt: "2026-11-30T00:00:00.000Z",
};

describe("qwenConfig", () => {
  it("writes providers entry and model.name while preserving hooks and permissions", () => {
    const original = JSON.stringify(
      {
        security: { auth: { selectedType: "qwen-subscription" } },
        model: { name: "qwen-subscription/qwen3.5" },
        permissions: { trustDirectories: ["C:\\Side projects\\api"] },
        hooks: { SessionStart: [{ matcher: "*" }] },
      },
      null,
      2,
    );

    const patched = applyQwenCustomProvider(original, SAMPLE_PROFILE, false);
    expect(patched.capturedOfficialModel).toBe("qwen-subscription/qwen3.5");
    expect(patched.capturedOfficialAuthType).toBe("qwen-subscription");

    const parsed = JSON.parse(patched.content) as Record<string, unknown>;
    expect(parsed.permissions).toEqual({ trustDirectories: ["C:\\Side projects\\api"] });
    expect(parsed.hooks).toEqual({ SessionStart: [{ matcher: "*" }] });
    expect(parsed.model).toEqual({ name: "switchboard_bailian-custom/qwen3-coder-plus" });
    expect(parsed.providers).toEqual({
      "switchboard_bailian-custom": {
        baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
        apiKey: "sk-qwen-secret",
        protocol: "openai",
        authType: "bearer",
        models: [
          {
            model: "qwen3-coder-plus",
            displayName: "qwen3-coder-plus",
            contextWindow: 262144,
          },
        ],
      },
    });

    expect(inspectQwenConfig(patched.content)).toEqual({
      modelName: "switchboard_bailian-custom/qwen3-coder-plus",
      authSelectedType: "qwen-subscription",
      switchboardProviders: ["switchboard_bailian-custom"],
    });
  });

  it("restores official Qwen model and removes empty switchboard providers map", () => {
    const original = JSON.stringify({
      security: { auth: { selectedType: "qwen-subscription" } },
      model: { name: "qwen-subscription/qwen3.5" },
    });
    const custom = applyQwenCustomProvider(original, SAMPLE_PROFILE, false);
    const restored = applyQwenOfficialAccount(
      custom.content,
      custom.capturedOfficialModel,
      custom.capturedOfficialAuthType,
    );

    const parsed = JSON.parse(restored) as Record<string, unknown>;
    expect(parsed.providers).toBeUndefined();
    expect(parsed.model).toEqual({ name: "qwen-subscription/qwen3.5" });
    expect(parsed.security).toEqual({ auth: { selectedType: "qwen-subscription" } });
  });

  it("never puts a token from an unreadable settings file into the error", () => {
    const unreadable = 'sk-live-token-1234 {"providers": {"x": {"apiKey": "sk-live-token-1234"}}}';
    const failures: unknown[] = [];
    for (const attempt of [
      () => applyQwenCustomProvider(unreadable, SAMPLE_PROFILE, false),
      () => applyQwenOfficialAccount(unreadable, undefined, undefined),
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
      expect(message).toBe("Qwen settings.json is not valid JSON");
      expect(message).not.toContain("sk-live");
    }
  });
});
