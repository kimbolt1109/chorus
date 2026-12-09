import type { BackendView } from "@chorus/core";
import { describe, expect, it } from "vitest";

import {
  backendFormValues,
  backendHost,
  backendOptionChips,
  draftFromValues,
  emptyBackendFormValues,
  formatContextLength,
  formatTestedAge,
  providersNeedAttention,
  testResultText,
} from "./backendsModel";

function backend(overrides: Partial<BackendView> = {}): BackendView {
  return {
    id: "glm",
    cli: "claude",
    name: "GLM 5.2 on Z.ai",
    baseUrl: "https://api.z.ai/api/anthropic",
    modelName: "glm-5.2",
    maxContextLength: 200_000,
    authTokenMasked: "sk-••••••fake",
    hasAuthToken: true,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("backend display helpers", () => {
  it("formats the context length with commas, or leaves it out when unset", () => {
    expect(formatContextLength(200_000)).toBe("200,000 tokens");
    expect(formatContextLength(null)).toBeNull();
  });

  it("shows the host of a base URL and falls back to the text as typed", () => {
    expect(backendHost("https://api.z.ai/api/anthropic")).toBe("api.z.ai");
    expect(backendHost("not a url")).toBe("not a url");
  });

  it("words the test age in plain steps", () => {
    const now = Date.parse("2026-12-09T12:00:00.000Z");
    expect(formatTestedAge(now - 20_000, now)).toBe("Tested just now");
    expect(formatTestedAge(now - 4 * 60_000, now)).toBe("Tested 4 minutes ago");
    expect(formatTestedAge(now - 60 * 60_000, now)).toBe("Tested 1 hour ago");
    expect(formatTestedAge(now - 30 * 60 * 60_000, now)).toBe("Tested yesterday");
    expect(formatTestedAge(now - 3 * 24 * 60 * 60_000, now)).toBe("Tested 3 days ago");
  });

  it("shows the latency for a reachable endpoint and the reason otherwise", () => {
    const base = { endpointTested: "https://api.z.ai", latencyMs: 212.4 };
    expect(testResultText({ ...base, ok: true, statusCode: 200, message: "ok" })).toBe(
      "Reachable, token accepted · 212 ms",
    );
    expect(testResultText({ ...base, ok: false, statusCode: 401, message: "Token rejected" })).toBe(
      "Token rejected · 401",
    );
    expect(testResultText({ ...base, ok: false, statusCode: null, message: "Unreachable" })).toBe(
      "Unreachable",
    );
  });

  it("lists the option chips of each tool, with the contract default when unset", () => {
    expect(backendOptionChips(backend({ cli: "claude", claudeAuthMode: "api_key" }))).toEqual([
      "API key",
    ]);
    expect(backendOptionChips(backend({ cli: "codex" }))).toEqual(["Responses"]);
    expect(
      backendOptionChips(backend({ cli: "qwen", qwenProtocol: "openai", qwenAuthType: "bearer" })),
    ).toEqual(["OpenAI protocol", "Bearer"]);
  });

  it("asks for attention when a tool is signed out, overridden, or a test failed", () => {
    const clean = {
      cli: "claude" as const,
      displayName: "Claude Code",
      installed: true,
      version: "2.1.37",
      configPath: "~/.claude/settings.json",
      auth: { loggedIn: true, accountLabel: null, planLabel: null, method: null },
      everywhere: { mode: "official" as const, backendId: null },
      activeSummary: "Your account.",
      externalOverride: null,
      envConflicts: [],
      backends: [],
    };
    expect(providersNeedAttention([clean], new Set())).toBe(false);
    expect(providersNeedAttention([clean], new Set(["glm"]))).toBe(true);
    expect(
      providersNeedAttention(
        [{ ...clean, envConflicts: [{ name: "OPENCODE_CONFIG_CONTENT", detail: "Set" }] }],
        new Set(),
      ),
    ).toBe(true);
    expect(
      providersNeedAttention([{ ...clean, auth: { ...clean.auth, loggedIn: false } }], new Set()),
    ).toBe(true);
  });
});

describe("backend form", () => {
  it("builds a draft with only the option its tool uses", () => {
    const values = {
      ...emptyBackendFormValues("codex"),
      name: "  Azure OpenAI gateway ",
      baseUrl: "https://ledgerline-ai.openai.azure.com/openai",
      modelName: "gpt-6.2-sol",
      authToken: "demo-token-not-real",
      maxContext: "400000",
      options: { ...emptyBackendFormValues("codex").options, codexWireApi: "chat" as const },
    };
    const result = draftFromValues("codex", values);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.draft).toEqual({
      name: "Azure OpenAI gateway",
      baseUrl: "https://ledgerline-ai.openai.azure.com/openai",
      modelName: "gpt-6.2-sol",
      authToken: "demo-token-not-real",
      maxContextLength: 400_000,
      codexWireApi: "chat",
    });
  });

  it("leaves max context null when blank", () => {
    const values = {
      ...emptyBackendFormValues("opencode"),
      name: "DeepSeek",
      baseUrl: "https://api.deepseek.com",
      modelName: "deepseek-v4.1-flash",
    };
    const result = draftFromValues("opencode", values);
    expect(result.ok && result.draft.maxContextLength).toBeNull();
  });

  it("names the first field that is wrong", () => {
    const filled = {
      ...emptyBackendFormValues("claude"),
      name: "GLM",
      baseUrl: "https://api.z.ai",
      modelName: "glm-5.2",
    };
    expect(draftFromValues("claude", { ...filled, name: " " })).toMatchObject({
      ok: false,
      field: "name",
    });
    expect(draftFromValues("claude", { ...filled, maxContext: "0" })).toMatchObject({
      ok: false,
      field: "maxContextLength",
    });
    expect(draftFromValues("claude", { ...filled, maxContext: "12k" })).toMatchObject({
      ok: false,
      field: "maxContextLength",
    });
  });

  it("opens an edit with the stored values and an empty token, so the stored one is kept", () => {
    const values = backendFormValues(backend({ cli: "claude", claudeAuthMode: "api_key" }));
    expect(values).toMatchObject({
      name: "GLM 5.2 on Z.ai",
      maxContext: "200000",
      authToken: "",
      options: { claudeAuthMode: "api_key" },
    });
  });
});
