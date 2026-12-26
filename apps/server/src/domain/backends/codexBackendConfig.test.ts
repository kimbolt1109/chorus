import { ValidationError } from "@chorus/core";
import { describe, expect, it } from "vitest";

import {
  applyCodexCustomProvider,
  applyCodexOfficialAccount,
  inspectCodexConfig,
  isCodexOnBackend,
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

const GATEWAY: Backend = {
  ...SAMPLE_PROFILE,
  id: "b1",
  modelName: "glm-5",
  maxContextLength: null,
};

/** The keys before the first table header, which is where Codex looks for the model. */
function linesBefore(content: string, header: string): string {
  return content.slice(0, content.indexOf(header));
}

describe("codexConfig on ordinary files with unusual shapes", () => {
  it.each([
    [
      "an array of tables comes first",
      'approval_policy = "never"\n\n[[skills.config]]\npath = "a"\nenabled = true\n',
      "[[skills.config]]",
    ],
    [
      "a header carries a comment",
      'model = "gpt-5.6"\n\n[profiles.fast] # cheap runs\nmodel = "gpt-5.6-mini"\n',
      "[profiles.fast]",
    ],
    [
      "a quoted text holds a line that looks like a header",
      'model = "gpt-5.6"\ndeveloper_instructions = """\nBe brief.\n\n[Style]\nmodel = "none"\n"""\n\n[tui]\ntheme = "dark"\n',
      "[tui]",
    ],
    [
      "a literal text holds a line that looks like a header",
      "developer_instructions = '''\n[Style]\nC:\\temp\\'''\nmodel = \"gpt-5.6\"\n\n[tui]\ntheme = \"dark\"\n",
      "[tui]",
    ],
    [
      "a list value spans lines",
      'notify = [\n  ["a"], # first\n  ["b"]\n]\nmodel = "gpt-5.6"\n\n[tui]\ntheme = "dark"\n',
      "[tui]",
    ],
  ])("switches the root keys and puts the file back when %s", (_shape, original, firstHeader) => {
    const patched = applyCodexCustomProvider(original, GATEWAY, false);

    const root = linesBefore(patched.content, firstHeader);
    expect(root).toContain('model = "glm-5"');
    expect(root).toContain('model_provider = "switchboard_b1"');
    expect(inspectCodexConfig(patched.content)).toEqual({
      model: "glm-5",
      modelProvider: "switchboard_b1",
      modelContextWindow: null,
    });
    expect(applyCodexOfficialAccount(patched.content, patched.capturedOfficialModel)).toBe(
      original,
    );
  });

  it("keeps Windows line endings and a comment behind the model", () => {
    const original = 'model = "gpt-5.6" # daily\r\n\r\n[tui]\r\ntheme = "dark"\r\n';

    const patched = applyCodexCustomProvider(original, GATEWAY, false);

    expect(patched.content).toContain('model = "glm-5" # daily\r\n');
    expect(patched.content.replaceAll("\r\n", "")).not.toContain("\n");
    expect(applyCodexOfficialAccount(patched.content, "gpt-5.6")).toBe(original);
  });

  it("keeps a comment that the owner wrote under Uriel's provider block", () => {
    const patched = applyCodexCustomProvider(SAMPLE_TOML, GATEWAY, false).content;
    const edited = `${patched}\n# my own table\n[history]\npersistence = "none"\n`;

    const restored = applyCodexOfficialAccount(edited, "gpt-5.4");

    expect(restored).toContain('# my own table\n[history]\npersistence = "none"\n');
    expect(restored).not.toContain("switchboard_b1");
  });

  it.each([
    ["an unfinished text", 'developer_instructions = """\nsk-live-1234\n[tui]\n', "line 1"],
    ["a line that is not a setting", 'model = "x"\nsk-live-1234\n', "line 2"],
    [
      "providers written as one inline value",
      'model_providers = { corp = { name = "sk-live-1234" } }\n',
      "line 1",
    ],
  ])("refuses to change a file with %s, and does not quote it", (_shape, original, line) => {
    const attempt = () => applyCodexCustomProvider(original, GATEWAY, false);

    expect(attempt).toThrow(ValidationError);
    expect(attempt).toThrow(/~\/\.codex\/config\.toml/);
    expect(attempt).toThrow(new RegExp(line));
    expect(attempt).not.toThrow(/sk-live/);
  });
});

describe("codexConfig going back to the owner's own provider", () => {
  const OWN = `model = "gpt-5.6" # daily
model_provider = "azure"
model_context_window = 400_000

[model_providers.azure]
name = "Azure"
`;

  it("puts back the model, the provider and the context window word for word", () => {
    const patched = applyCodexCustomProvider(OWN, SAMPLE_PROFILE, false);

    const restored = applyCodexOfficialAccount(patched.content, patched.capturedOfficialModel, {
      lines: patched.capturedOfficialLines,
      written: SAMPLE_PROFILE,
    });

    expect(restored).toBe(OWN);
  });

  it("without saved values removes only what the backend wrote", () => {
    const patched = applyCodexCustomProvider(OWN, SAMPLE_PROFILE, false);
    const edited = patched.content.replace("= 256000", "= 300000");

    const restored = applyCodexOfficialAccount(edited, undefined, { written: SAMPLE_PROFILE });

    expect(inspectCodexConfig(restored)).toEqual({
      model: null,
      modelProvider: null,
      modelContextWindow: 300000,
    });
  });

  it("keeps a provider the owner chose by hand while the backend was in use", () => {
    const patched = applyCodexCustomProvider(OWN, SAMPLE_PROFILE, false);
    const edited = patched.content.replace('"switchboard_openrouter-1"', '"corp"');

    const restored = applyCodexOfficialAccount(edited, patched.capturedOfficialModel, {
      lines: patched.capturedOfficialLines,
      written: SAMPLE_PROFILE,
    });

    expect(inspectCodexConfig(restored)).toEqual({
      model: "gpt-5.6",
      modelProvider: "corp",
      modelContextWindow: 400000,
    });
  });

  it("does not keep a model or a window picked for the backend", () => {
    const patched = applyCodexCustomProvider(SAMPLE_TOML, SAMPLE_PROFILE, false);
    const edited = patched.content
      .replace('"openai/gpt-5.4"', '"openai/gpt-5.4-mini"')
      .replace("= 256000", "= 64000");

    const restored = applyCodexOfficialAccount(edited, patched.capturedOfficialModel, {
      lines: patched.capturedOfficialLines,
      written: SAMPLE_PROFILE,
    });

    expect(restored).toBe(SAMPLE_TOML);
  });

  it("puts every saved value back when the backend is not known any more", () => {
    const patched = applyCodexCustomProvider(OWN, SAMPLE_PROFILE, false);
    const edited = patched.content
      .replace('"switchboard_openrouter-1"', '"corp"')
      .replace('"openai/gpt-5.4"', '"corp-model"');

    const restored = applyCodexOfficialAccount(edited, patched.capturedOfficialModel, {
      lines: patched.capturedOfficialLines,
    });

    expect(restored).toBe(OWN);
  });

  it("keeps a model picked together with another provider", () => {
    const patched = applyCodexCustomProvider(OWN, SAMPLE_PROFILE, false);
    const edited = patched.content
      .replace('"switchboard_openrouter-1"', '"corp"')
      .replace('"openai/gpt-5.4"', '"corp-model"');

    const restored = applyCodexOfficialAccount(edited, patched.capturedOfficialModel, {
      lines: patched.capturedOfficialLines,
      written: SAMPLE_PROFILE,
    });

    expect(inspectCodexConfig(restored)).toMatchObject({
      model: "corp-model",
      modelProvider: "corp",
    });
  });

  it("tells a file that is on a backend from one that names another provider", () => {
    expect(isCodexOnBackend('model_provider = "switchboard_b1"\n', GATEWAY)).toBe(true);
    expect(isCodexOnBackend(null, GATEWAY)).toBe(true);
    expect(isCodexOnBackend('model_provider = "corp"\n', null)).toBe(true);
    expect(isCodexOnBackend('model_provider = "corp"\n', GATEWAY)).toBe(false);
  });
});

describe("codexConfig leaving a Switchboard provider that Uriel does not know", () => {
  const TABLES = `[model_providers.switchboard_old]
name = "Old"
# the address of the old gateway
base_url = "https://old.example.test/v1"
experimental_bearer_token = "tok-old"

[model_providers.switchboard_old.http_headers]
X-Team = "a"
`;
  const ROOT = 'model = "kimi-k3"\nmodel_provider = "switchboard_old"\n\n';

  function thereAndBack(original: string): string {
    const patched = applyCodexCustomProvider(original, GATEWAY, false);
    expect(patched.content).not.toContain("tok-old");
    return applyCodexOfficialAccount(patched.content, patched.capturedOfficialModel, {
      lines: patched.capturedOfficialLines,
      providerTables: patched.capturedProviderTables,
      written: GATEWAY,
    });
  }

  it("puts its tables back with the line that names it", () => {
    const original = `${ROOT}[tui]\ntheme = "dark"\n\n${TABLES}`;

    expect(thereAndBack(original)).toBe(original);
  });

  it("keeps the rest of the file when the tables stood in the middle", () => {
    const restored = thereAndBack(`${ROOT}${TABLES}\n[tui]\ntheme = "dark"\n`);

    expect(restored).toBe(`${ROOT}[tui]\ntheme = "dark"\n\n${TABLES}`);
  });

  it("does not name a provider whose table is nowhere to be found", () => {
    const restored = thereAndBack(`${ROOT}[tui]\ntheme = "dark"\n`);

    expect(inspectCodexConfig(restored)).toMatchObject({ model: "kimi-k3", modelProvider: null });
  });
});
