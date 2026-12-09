import { parse } from "jsonc-parser";
import { describe, expect, it } from "vitest";

import type { Backend } from "./backendModel.js";
import {
  applyOpenCodeCustomProvider,
  applyOpenCodeOfficialAccount,
  inspectOpenCodeConfig,
} from "./opencodeBackendConfig.js";

const SAMPLE_JSONC = `// OpenCode V2 configuration.
// Keep this comment intact.
{
  "$schema": "https://opencode.ai/config.json",
  "providers": {
    "coarena": {
      "name": "Coarena",
      "package": "@opencode/ai/providers/openai-compatible",
      "settings": {
        "baseURL": "https://coarena.ai/api/v1"
      }
    }
  }
}
`;

const SAMPLE_PROFILE: Backend = {
  id: "my-oc",
  cliId: "opencode",
  name: "DeepInfra",
  baseUrl: "https://api.deepinfra.com/v1/openai",
  modelName: "Qwen/Qwen3-Coder",
  authToken: "di-secret-key",
  maxContextLength: 262144,
  openCodeProtocol: "openai-compatible",
  createdAt: "2026-11-30T00:00:00.000Z",
  updatedAt: "2026-11-30T00:00:00.000Z",
};

describe("opencodeConfig", () => {
  it("preserves comments and existing providers while activating custom provider", () => {
    const patched = applyOpenCodeCustomProvider(SAMPLE_JSONC, SAMPLE_PROFILE, false);
    expect(patched.capturedOfficialModel).toBeNull();
    expect(patched.content).toContain("// OpenCode V2 configuration.");
    expect(patched.content).toContain("// Keep this comment intact.");

    const parsed = parse(patched.content) as {
      model: string;
      providers: Record<string, Record<string, unknown>>;
    };
    expect(parsed.model).toBe("switchboard_my-oc/Qwen/Qwen3-Coder");
    expect(parsed.providers.coarena).toBeDefined();
    expect(parsed.providers["switchboard_my-oc"]).toMatchObject({
      name: "DeepInfra",
      package: "@opencode/ai/providers/openai-compatible",
      settings: {
        baseURL: "https://api.deepinfra.com/v1/openai",
        apiKey: "di-secret-key",
      },
    });

    expect(inspectOpenCodeConfig(patched.content)).toEqual({
      model: "switchboard_my-oc/Qwen/Qwen3-Coder",
      switchboardProviders: ["switchboard_my-oc"],
    });
  });

  it("restores official account without touching coarena or comments", () => {
    const custom = applyOpenCodeCustomProvider(SAMPLE_JSONC, SAMPLE_PROFILE, false);
    const restored = applyOpenCodeOfficialAccount(custom.content, custom.capturedOfficialModel);

    expect(restored).toContain("// Keep this comment intact.");
    const parsed = parse(restored) as {
      model?: string;
      providers: Record<string, unknown>;
    };
    expect(parsed.model).toBeUndefined();
    expect(parsed.providers.coarena).toBeDefined();
    expect(parsed.providers["switchboard_my-oc"]).toBeUndefined();
  });

  it("keeps comments when a backend is applied", () => {
    const original = '{\n  // my note\n  "theme": "dark"\n}';
    const patched = applyOpenCodeCustomProvider(original, SAMPLE_PROFILE, false);

    expect(patched.content).toContain("// my note");
    expect(patched.content).toContain('"theme": "dark"');
  });
});
