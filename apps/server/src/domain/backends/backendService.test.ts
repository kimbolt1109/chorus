import type { BackendCli, BackendDraft } from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { configureLogging } from "@/lib/logger.js";

import type {
  Backend,
  BackendCliId,
  OfficialAccountSnapshot,
  WrittenBackend,
} from "./backendModel.js";
import { BACKEND_CLI_IDS } from "./backendModel.js";
import type {
  AuthLaunchResult,
  CliAdapter,
  CliEnvironmentSnapshot,
  EndpointProber,
  EnvConflictDetector,
} from "./backendPorts.js";
import { BackendService } from "./backendService.js";
import type { BackendStore, SwitchboardExport, SwitchboardSource } from "./backendServicePort.js";
import type { StoredBackend, StoredBackendSelection } from "./storedBackend.js";
import type { TokenVault } from "./tokenVault.js";

const TOKEN = "synthetic-secret-token-1234abcd";
const OTHER_TOKEN = "synthetic-other-token-9876wxyz";

class FakeStore implements BackendStore {
  readonly backends = new Map<string, StoredBackend>();
  readonly selections = new Map<BackendCli, StoredBackendSelection>();

  listBackends(): StoredBackend[] {
    return [...this.backends.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }
  getBackend(id: string): StoredBackend | null {
    return this.backends.get(id) ?? null;
  }
  saveBackend(backend: StoredBackend): void {
    this.backends.set(backend.id, backend);
  }
  removeBackend(id: string): void {
    this.backends.delete(id);
    for (const [cli, selection] of this.selections) {
      if (selection.backendId === id) {
        this.selections.set(cli, { ...selection, mode: "official", backendId: null });
      }
    }
  }
  getBackendSelection(cli: BackendCli): StoredBackendSelection | null {
    return this.selections.get(cli) ?? null;
  }
  saveBackendSelection(selection: StoredBackendSelection): void {
    this.selections.set(selection.cli, selection);
  }
}

class FakeVault implements TokenVault {
  failUnprotect = false;
  protect(plain: string): Promise<string> {
    return Promise.resolve(`sealed:${Buffer.from(plain, "utf8").toString("base64")}`);
  }
  unprotect(sealed: string): Promise<string> {
    if (this.failUnprotect) {
      return Promise.reject(new Error("the vault is locked"));
    }
    return Promise.resolve(Buffer.from(sealed.slice("sealed:".length), "base64").toString("utf8"));
  }
}

interface CustomCall {
  backend: Backend;
  alreadyInCustomMode: boolean;
}

class FakeAdapter implements CliAdapter {
  /** Runs while a switch is under way, so a test can hold it open or break it. */
  duringSwitch: () => Promise<void> = () => Promise.resolve();
  readonly customCalls: CustomCall[] = [];
  readonly officialCalls: OfficialAccountSnapshot[] = [];
  captured: Partial<OfficialAccountSnapshot> = {};
  /** False when the tool's file names another provider by the time the owner goes back. */
  onBackend = true;
  environment: Partial<CliEnvironmentSnapshot> = {};
  authLaunches = 0;
  authResult: AuthLaunchResult = { command: "", launched: false, message: "" };

  constructor(readonly cliId: BackendCliId) {}

  inspectEnvironment(): Promise<CliEnvironmentSnapshot> {
    return Promise.resolve({
      installed: true,
      version: "1.0.0",
      configPath: `/home/.${this.cliId}/settings`,
      configExists: true,
      auth: {
        loggedIn: false,
        accountLabel: null,
        planLabel: null,
        method: null,
        rawSummary: "not signed in",
      },
      detectedExternalOverride: null,
      ...this.environment,
    });
  }
  applyOfficialAccount(
    snapshot: OfficialAccountSnapshot,
    written?: WrittenBackend | null,
  ): Promise<boolean> {
    this.officialCalls.push(snapshot);
    return Promise.resolve(this.onBackend || written == null);
  }
  async applyCustomProvider(
    backend: Backend,
    alreadyInCustomMode: boolean,
    keep?: (replaced: OfficialAccountSnapshot) => Promise<void>,
  ): Promise<OfficialAccountSnapshot> {
    this.customCalls.push({ backend, alreadyInCustomMode });
    if (!alreadyInCustomMode) await keep?.(this.captured);
    await this.duringSwitch();
    return alreadyInCustomMode ? {} : this.captured;
  }
  launchOfficialAuth(): Promise<AuthLaunchResult> {
    this.authLaunches += 1;
    return Promise.resolve(this.authResult);
  }
}

function draft(overrides: Partial<BackendDraft> = {}): BackendDraft {
  return {
    name: "Example Gateway",
    baseUrl: "https://gateway.example.test/",
    modelName: "example-model",
    authToken: TOKEN,
    maxContextLength: 200000,
    ...overrides,
  };
}

function exported(overrides: Partial<SwitchboardExport> = {}): SwitchboardExport {
  return {
    profiles: [],
    malformed: 0,
    selections: {},
    officialSnapshots: {},
    ...overrides,
  };
}

function switchboardProfile(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "sb-1",
    cliId: "claude",
    name: "Switchboard Gateway",
    baseUrl: "https://sb.example.test",
    modelName: "sb-model",
    authToken: OTHER_TOKEN,
    maxContextLength: 128000,
    claudeAuthMode: "api_key",
    ...overrides,
  };
}

let store: FakeStore;
let vault: FakeVault;
let adapters: Record<BackendCliId, FakeAdapter>;
let probed: Array<{ cliId: BackendCliId; authToken: string; claudeAuthMode?: string }>;
let probeMessage: (token: string) => string;
let switchboard: { current: SwitchboardExport | null };
let service: BackendService;
let logLines: string[];
let tick: number;
let sequence: number;

beforeEach(() => {
  store = new FakeStore();
  vault = new FakeVault();
  adapters = {
    claude: new FakeAdapter("claude"),
    codex: new FakeAdapter("codex"),
    opencode: new FakeAdapter("opencode"),
    qwen: new FakeAdapter("qwen"),
  };
  probed = [];
  probeMessage = () => "Reachable and authenticated (HTTP 200) in 12ms.";
  switchboard = { current: null };
  logLines = [];
  tick = 0;
  sequence = 0;
  configureLogging({ level: "debug", sink: (line) => logLines.push(line) });

  const prober: EndpointProber = {
    testConnection: (input) => {
      probed.push({
        cliId: input.cliId,
        authToken: input.authToken,
        claudeAuthMode: input.claudeAuthMode,
      });
      return Promise.resolve({
        ok: true,
        statusCode: 200,
        latencyMs: 12,
        endpointTested: `${input.baseUrl}/models`,
        message: probeMessage(input.authToken),
      });
    },
  };
  const envDetector: EnvConflictDetector = {
    detectForCli: (cli) =>
      cli === "claude"
        ? [{ name: "ANTHROPIC_BASE_URL", cliId: "claude", detail: "Shell variable overrides it." }]
        : [],
  };
  const source: SwitchboardSource = { read: () => Promise.resolve(switchboard.current) };

  service = new BackendService({
    store,
    vault,
    adapters,
    prober,
    envDetector,
    switchboard: source,
    clock: () => `2026-12-09T00:00:${String((tick += 1)).padStart(2, "0")}.000Z`,
    newId: () => `backend-${(sequence += 1)}`,
  });
});

afterEach(() => {
  configureLogging({ level: "info" });
});

describe("BackendService.save", () => {
  it("stores the backend with a sealed token and returns it masked", async () => {
    const view = await service.save({ cli: "claude", draft: draft({ claudeAuthMode: "api_key" }) });

    expect(view).toMatchObject({
      id: "backend-1",
      cli: "claude",
      name: "Example Gateway",
      baseUrl: "https://gateway.example.test",
      modelName: "example-model",
      maxContextLength: 200000,
      hasAuthToken: true,
      claudeAuthMode: "api_key",
    });
    expect(view.authTokenMasked).toBe("synt••••abcd");
    expect(store.getBackend("backend-1")?.tokenCipher).toBe(await vault.protect(TOKEN));
    expect(JSON.stringify([...store.backends.values()])).not.toContain(TOKEN);
  });

  it("keeps only the option that belongs to the tool", async () => {
    const view = await service.save({
      cli: "codex",
      draft: draft({ codexWireApi: "chat", claudeAuthMode: "api_key", qwenProtocol: "gemini" }),
    });

    expect(view.codexWireApi).toBe("chat");
    expect(view.claudeAuthMode).toBeUndefined();
    expect(view.qwenProtocol).toBeUndefined();
    expect(store.getBackend(view.id)?.options).toEqual({ codexWireApi: "chat" });
  });

  it("refuses a new backend without a token and an address that is not http", async () => {
    await expect(service.save({ cli: "claude", draft: draft({ authToken: "" }) })).rejects.toThrow(
      /Auth token/,
    );
    await expect(
      service.save({ cli: "claude", draft: draft({ baseUrl: "ftp://example.test" }) }),
    ).rejects.toThrow(/http/);
    expect(store.backends.size).toBe(0);
  });

  it("keeps the stored token when an edit leaves the token empty", async () => {
    const created = await service.save({ cli: "qwen", draft: draft() });
    const sealedBefore = store.getBackend(created.id)?.tokenCipher;

    const edited = await service.save({
      cli: "qwen",
      id: created.id,
      draft: draft({ name: "Renamed", authToken: "", maxContextLength: null }),
    });

    expect(edited).toMatchObject({ name: "Renamed", maxContextLength: null, hasAuthToken: true });
    expect(edited.authTokenMasked).toBe(created.authTokenMasked);
    expect(store.getBackend(created.id)?.tokenCipher).toBe(sealedBefore);
    expect(edited.createdAt).toBe(created.createdAt);
    expect(edited.updatedAt).not.toBe(created.updatedAt);
  });

  it("seals a new token when an edit gives one", async () => {
    const created = await service.save({ cli: "qwen", draft: draft() });

    const edited = await service.save({
      cli: "qwen",
      id: created.id,
      draft: draft({ authToken: OTHER_TOKEN }),
    });

    expect(edited.authTokenMasked).toBe("synt••••wxyz");
    expect(await service.reveal({ id: created.id })).toEqual({ authToken: OTHER_TOKEN });
  });

  it("writes an edit through to the tool's settings when the backend is in use everywhere", async () => {
    const created = await service.save({ cli: "claude", draft: draft() });
    await service.useEverywhere({ cli: "claude", backendId: created.id });

    await service.save({
      cli: "claude",
      id: created.id,
      draft: draft({ modelName: "newer-model", authToken: "" }),
    });

    const last = adapters.claude.customCalls.at(-1);
    expect(last?.alreadyInCustomMode).toBe(true);
    expect(last?.backend).toMatchObject({ modelName: "newer-model", authToken: TOKEN });
  });

  it("does not touch the tool's settings when the edited backend is not in use", async () => {
    const created = await service.save({ cli: "claude", draft: draft() });

    await service.save({ cli: "claude", id: created.id, draft: draft({ name: "Other" }) });

    expect(adapters.claude.customCalls).toEqual([]);
  });

  it("refuses an edit that names another tool, and a backend that does not exist", async () => {
    const created = await service.save({ cli: "claude", draft: draft() });

    await expect(service.save({ cli: "codex", id: created.id, draft: draft() })).rejects.toThrow(
      /different tool/,
    );
    await expect(service.save({ cli: "claude", id: "missing", draft: draft() })).rejects.toThrow(
      /was not found/,
    );
  });
});

describe("BackendService.clone", () => {
  it("copies the backend under a new id with the same sealed token", async () => {
    const created = await service.save({
      cli: "codex",
      draft: draft({ name: "Gateway", codexWireApi: "chat" }),
    });

    const copy = await service.clone({ id: created.id });

    expect(copy).toMatchObject({
      cli: "codex",
      name: "Gateway (Copy)",
      baseUrl: created.baseUrl,
      codexWireApi: "chat",
      authTokenMasked: created.authTokenMasked,
    });
    expect(copy.id).not.toBe(created.id);
    expect(store.getBackend(copy.id)?.tokenCipher).toBe(store.getBackend(created.id)?.tokenCipher);
    expect(await service.reveal({ id: copy.id })).toEqual({ authToken: TOKEN });
  });

  it("shortens a long name so the copy still fits the name limit", async () => {
    const created = await service.save({ cli: "claude", draft: draft({ name: "n".repeat(80) }) });

    const copy = await service.clone({ id: created.id });

    expect(copy.name).toHaveLength(80);
    expect(copy.name.endsWith(" (Copy)")).toBe(true);
  });

  it("refuses to clone a backend that does not exist", async () => {
    await expect(service.clone({ id: "missing" })).rejects.toThrow(/was not found/);
  });
});

describe("BackendService.useEverywhere", () => {
  it("writes the backend into the tool and keeps the official model it replaced", async () => {
    adapters.claude.captured = { claudeModel: "official-model" };
    const created = await service.save({ cli: "claude", draft: draft() });

    const overview = await service.useEverywhere({ cli: "claude", backendId: created.id });

    expect(adapters.claude.customCalls).toHaveLength(1);
    expect(adapters.claude.customCalls[0]).toMatchObject({
      alreadyInCustomMode: false,
      backend: { id: created.id, cliId: "claude", authToken: TOKEN },
    });
    expect(overview.everywhere).toEqual({ mode: "custom", backendId: created.id });
    expect(overview.activeSummary).toBe("Example Gateway (example-model)");
    expect(overview.externalOverride).toBeNull();
    expect(store.getBackendSelection("claude")).toMatchObject({
      mode: "custom",
      backendId: created.id,
      officialSnapshot: JSON.stringify({ claudeModel: "official-model" }),
    });
  });

  it("does not capture the official model again when the tool is already on a backend", async () => {
    adapters.claude.captured = { claudeModel: "official-model" };
    const first = await service.save({ cli: "claude", draft: draft() });
    const second = await service.save({ cli: "claude", draft: draft({ name: "Second" }) });
    await service.useEverywhere({ cli: "claude", backendId: first.id });

    await service.useEverywhere({ cli: "claude", backendId: second.id });

    expect(adapters.claude.customCalls.map((call) => call.alreadyInCustomMode)).toEqual([
      false,
      true,
    ]);
    expect(store.getBackendSelection("claude")?.officialSnapshot).toBe(
      JSON.stringify({ claudeModel: "official-model" }),
    );
  });

  it("puts the tool back on its official account with the saved settings", async () => {
    adapters.qwen.captured = { qwenModel: "official-model", qwenAuthType: "qwen-oauth" };
    const created = await service.save({ cli: "qwen", draft: draft() });
    await service.useEverywhere({ cli: "qwen", backendId: created.id });

    const overview = await service.useEverywhere({ cli: "qwen", backendId: null });

    expect(adapters.qwen.officialCalls).toEqual([
      { qwenModel: "official-model", qwenAuthType: "qwen-oauth" },
    ]);
    expect(overview.everywhere).toEqual({ mode: "official", backendId: null });
    expect(store.getBackendSelection("qwen")).toMatchObject({ mode: "official", backendId: null });
  });

  it("finishes one switch of a tool before the next one starts", async () => {
    adapters.claude.captured = { claudeModel: "official-model" };
    const first = await service.save({ cli: "claude", draft: draft() });
    const second = await service.save({ cli: "claude", draft: draft({ name: "Second" }) });
    let finishFirst: () => void = () => undefined;
    adapters.claude.duringSwitch = () => new Promise((resolve) => (finishFirst = resolve));

    const one = service.useEverywhere({ cli: "claude", backendId: first.id });
    await expect.poll(() => adapters.claude.customCalls.length).toBe(1);
    const two = service.useEverywhere({ cli: "claude", backendId: second.id });
    const back = service.useEverywhere({ cli: "claude", backendId: null });
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(adapters.claude.customCalls).toHaveLength(1);
    expect(adapters.claude.officialCalls).toEqual([]);

    adapters.claude.duringSwitch = () => Promise.resolve();
    finishFirst();
    await Promise.all([one, two, back]);

    expect(adapters.claude.customCalls.map((call) => call.alreadyInCustomMode)).toEqual([
      false,
      true,
    ]);
    expect(adapters.claude.officialCalls).toEqual([{ claudeModel: "official-model" }]);
  });

  it("seals the replaced settings before the tool's file changes", async () => {
    adapters.claude.captured = {
      claudeModel: "official-model",
      claudeEnv: { ANTHROPIC_API_KEY: "sk-owner" },
    };
    const created = await service.save({ cli: "claude", draft: draft() });
    const saved: Array<string | null | undefined> = [];
    adapters.claude.duringSwitch = () => {
      saved.push(store.getBackendSelection("claude")?.officialSnapshot);
      return Promise.resolve();
    };

    await service.useEverywhere({ cli: "claude", backendId: created.id });

    expect(saved[0]).toContain("sealed:");
    expect(saved[0]).not.toContain("sk-owner");
    expect(JSON.stringify(await service.list({}))).not.toContain("sk-owner");

    await service.useEverywhere({ cli: "claude", backendId: null });
    expect(adapters.claude.officialCalls).toEqual([adapters.claude.captured]);
  });

  it("changes nothing when the replaced settings cannot be sealed or read back", async () => {
    adapters.claude.captured = { claudeModel: "m", claudeEnv: { ANTHROPIC_API_KEY: "sk-owner" } };
    const created = await service.save({ cli: "claude", draft: draft() });
    const protect = vi.spyOn(vault, "protect").mockRejectedValue(new Error("the vault is locked"));
    const switched = vi.fn(() => Promise.resolve());
    adapters.claude.duringSwitch = switched;

    await expect(service.useEverywhere({ cli: "claude", backendId: created.id })).rejects.toThrow(
      /locked/,
    );
    expect(switched).not.toHaveBeenCalled();
    expect(store.getBackendSelection("claude")?.mode ?? "official").toBe("official");

    protect.mockRestore();
    await service.useEverywhere({ cli: "claude", backendId: created.id });
    vault.failUnprotect = true;
    await expect(service.useEverywhere({ cli: "claude", backendId: null })).rejects.toThrow(
      /locked/,
    );
    expect(adapters.claude.officialCalls).toEqual([]);
    expect(store.getBackendSelection("claude")?.mode).toBe("custom");
  });

  describe("when the tool's file names another provider by then", () => {
    const OWN = { claudeModel: "opus", claudeEnv: { ANTHROPIC_API_KEY: "sk-owner" } };
    const claude = async () => (await service.list({})).clis[0];

    beforeEach(async () => {
      adapters.claude.captured = OWN;
      const created = await service.save({ cli: "claude", draft: draft() });
      await service.useEverywhere({ cli: "claude", backendId: created.id });
      adapters.claude.onBackend = false;
    });

    it("says that the previous setup is still saved, and puts it back when asked again", async () => {
      expect(await claude()).not.toHaveProperty("previousSetupSaved");

      const first = await service.useEverywhere({ cli: "claude", backendId: null });

      expect(first).toMatchObject({ everywhere: { mode: "official" }, previousSetupSaved: true });
      expect(await claude()).toMatchObject({ previousSetupSaved: true });
      expect(JSON.stringify([...store.selections.values()])).not.toContain("sk-owner");

      const second = await service.useEverywhere({ cli: "claude", backendId: null });

      expect(adapters.claude.officialCalls).toEqual([OWN, OWN]);
      expect(second).not.toHaveProperty("previousSetupSaved");
      expect(store.getBackendSelection("claude")?.officialSnapshot).toBeNull();
    });

    it("still has it after a switch that failed", async () => {
      await service.useEverywhere({ cli: "claude", backendId: null });
      const other = await service.save({ cli: "claude", draft: draft({ name: "Other" }) });
      adapters.claude.captured = { claudeModel: "newer", claudeEnv: {} };
      adapters.claude.duringSwitch = () => Promise.reject(new Error("the file is locked"));

      await expect(service.useEverywhere({ cli: "claude", backendId: other.id })).rejects.toThrow(
        /locked/,
      );

      expect(await claude()).toMatchObject({
        everywhere: { mode: "official" },
        previousSetupSaved: true,
      });
      await service.useEverywhere({ cli: "claude", backendId: null });
      expect(adapters.claude.officialCalls.at(-1)).toEqual(OWN);
    });
  });

  it("does nothing with a model that an earlier version left saved for a tool on no backend", async () => {
    store.saveBackendSelection({
      cli: "claude",
      mode: "official",
      backendId: null,
      officialSnapshot: JSON.stringify({ claudeModel: "old-model" }),
      updatedAt: "2026-12-09T00:00:00.000Z",
    });

    const overview = await service.useEverywhere({ cli: "claude", backendId: null });

    expect(overview).not.toHaveProperty("previousSetupSaved");
    expect(adapters.claude.officialCalls).toEqual([]);
  });

  it("refuses a backend of another tool and one that does not exist", async () => {
    const created = await service.save({ cli: "claude", draft: draft() });

    await expect(service.useEverywhere({ cli: "codex", backendId: created.id })).rejects.toThrow(
      /different tool/,
    );
    await expect(service.useEverywhere({ cli: "claude", backendId: "missing" })).rejects.toThrow(
      /was not found/,
    );
    expect(adapters.codex.customCalls).toEqual([]);
  });
});

describe("BackendService.remove", () => {
  it("restores the official account first when the backend is in use everywhere", async () => {
    adapters.codex.captured = { codexModel: "official-model" };
    const created = await service.save({ cli: "codex", draft: draft() });
    await service.useEverywhere({ cli: "codex", backendId: created.id });

    await service.remove({ id: created.id });

    expect(adapters.codex.officialCalls).toEqual([{ codexModel: "official-model" }]);
    expect(store.getBackend(created.id)).toBeNull();
    expect(store.getBackendSelection("codex")).toMatchObject({ mode: "official", backendId: null });
  });

  it("leaves the tool's settings alone when the backend is not in use", async () => {
    const created = await service.save({ cli: "codex", draft: draft() });

    expect(await service.remove({ id: created.id })).toEqual({});

    expect(adapters.codex.officialCalls).toEqual([]);
    expect(store.getBackend(created.id)).toBeNull();
  });

  it("refuses a backend that does not exist", async () => {
    await expect(service.remove({ id: "missing" })).rejects.toThrow(/was not found/);
  });
});

describe("BackendService.test", () => {
  it("probes the endpoint with the stored token and the tool's auth mode", async () => {
    const created = await service.save({
      cli: "claude",
      draft: draft({ claudeAuthMode: "api_key" }),
    });

    const result = await service.test({ id: created.id });

    expect(result).toMatchObject({ ok: true, statusCode: 200, latencyMs: 12 });
    expect(probed).toEqual([{ cliId: "claude", authToken: TOKEN, claudeAuthMode: "api_key" }]);
  });

  it("cuts the token out of a probe message that repeats it", async () => {
    probeMessage = (token) => `Gateway said: bad key ${token}`;
    const created = await service.save({ cli: "codex", draft: draft() });

    const result = await service.test({ id: created.id });

    expect(result.message).toBe("Gateway said: bad key [redacted]");
  });

  it("refuses a backend that does not exist", async () => {
    await expect(service.test({ id: "missing" })).rejects.toThrow(/was not found/);
  });
});

describe("BackendService.reveal", () => {
  it("returns the plaintext token", async () => {
    const created = await service.save({ cli: "claude", draft: draft() });

    expect(await service.reveal({ id: created.id })).toEqual({ authToken: TOKEN });
  });

  it("returns an empty token for an imported backend that had none", async () => {
    store.saveBackend({
      id: "bare",
      cli: "claude",
      name: "Bare",
      baseUrl: "https://bare.example.test",
      modelName: "m",
      maxContextLength: null,
      options: {},
      tokenCipher: null,
      createdAt: "2026-12-09T00:00:00.000Z",
      updatedAt: "2026-12-09T00:00:00.000Z",
    });

    expect(await service.reveal({ id: "bare" })).toEqual({ authToken: "" });
  });
});

describe("BackendService.signIn", () => {
  it("starts the named tool's own sign-in and returns what it said", async () => {
    adapters.codex.authResult = {
      command: "codex login",
      launched: true,
      message: 'Opened terminal running "codex login".',
    };

    expect(await service.signIn({ cli: "codex" })).toEqual({
      launched: true,
      message: 'Opened terminal running "codex login".',
    });
    expect(adapters.codex.authLaunches).toBe(1);
    expect(adapters.claude.authLaunches).toBe(0);
    expect(adapters.opencode.authLaunches).toBe(0);
    expect(adapters.qwen.authLaunches).toBe(0);
  });

  it("reports a sign-in that could not open a window without throwing, and leaves out the command", async () => {
    adapters.qwen.authResult = {
      command: "qwen",
      launched: false,
      message: 'Run "qwen" in your terminal to complete login.',
    };

    const result = await service.signIn({ cli: "qwen" });

    expect(result).toEqual({
      launched: false,
      message: 'Run "qwen" in your terminal to complete login.',
    });
    expect(Object.keys(result).sort()).toEqual(["launched", "message"]);
  });
});

describe("BackendService.list", () => {
  it("returns one overview per tool with its state and its backends", async () => {
    adapters.claude.environment = {
      version: "2.0.0",
      auth: {
        loggedIn: true,
        accountLabel: "me@example.test",
        planLabel: "Max",
        method: "claude.ai",
        rawSummary: "me@example.test (Max)",
      },
    };
    adapters.codex.environment = { installed: false, detectedExternalOverride: "a provider" };
    const created = await service.save({ cli: "claude", draft: draft() });

    const { clis } = await service.list({});

    expect(clis.map((overview) => overview.cli)).toEqual([...BACKEND_CLI_IDS]);
    const claude = clis[0];
    expect(claude).toMatchObject({
      displayName: "Claude Code",
      installed: true,
      version: "2.0.0",
      auth: {
        loggedIn: true,
        accountLabel: "me@example.test",
        planLabel: "Max",
        method: "claude.ai",
      },
      everywhere: { mode: "official", backendId: null },
      activeSummary: "Claude Account (me@example.test)",
      envConflicts: [{ name: "ANTHROPIC_BASE_URL", detail: "Shell variable overrides it." }],
    });
    expect(claude?.backends.map((backend) => backend.id)).toEqual([created.id]);
    expect(Object.keys(claude?.auth ?? {}).sort()).toEqual([
      "accountLabel",
      "loggedIn",
      "method",
      "planLabel",
    ]);
    expect(clis[1]).toMatchObject({ installed: false, externalOverride: "a provider" });
    expect(clis[1]?.backends).toEqual([]);
  });

  it("shows a plain mask instead of failing when a token cannot be unsealed", async () => {
    store.saveBackend({
      id: "locked",
      cli: "opencode",
      name: "Locked",
      baseUrl: "https://locked.example.test",
      modelName: "m",
      maxContextLength: null,
      options: {},
      tokenCipher: "sealed:bm90LXJlYWRhYmxl",
      createdAt: "2026-12-09T00:00:00.000Z",
      updatedAt: "2026-12-09T00:00:00.000Z",
    });
    vault.failUnprotect = true;

    const { clis } = await service.list({});

    expect(clis[2]?.backends[0]).toMatchObject({
      authTokenMasked: "•".repeat(8),
      hasAuthToken: true,
    });
  });

  it("falls back to the official account when the selected backend is gone", async () => {
    store.saveBackendSelection({
      cli: "claude",
      mode: "custom",
      backendId: "gone",
      officialSnapshot: null,
      updatedAt: "2026-12-09T00:00:00.000Z",
    });

    const { clis } = await service.list({});

    expect(clis[0]?.everywhere).toEqual({ mode: "official", backendId: null });
  });
});

describe("BackendService.importSwitchboard", () => {
  it("brings providers in with sealed tokens and maps the tool selections", async () => {
    switchboard.current = exported({
      profiles: [
        switchboardProfile(),
        switchboardProfile({ id: "sb-2", cliId: "codex", codexWireApi: "chat", name: "Codex GW" }),
      ],
      selections: { claude: { mode: "custom", profileId: "sb-1" } },
      officialSnapshots: { claudeModel: "official-model", codexModel: "codex-official" },
    });

    const result = await service.importSwitchboard({});

    expect(result).toEqual({ imported: 2, skipped: 0 });
    const [claudeBackend, codexBackend] = store.listBackends();
    expect(claudeBackend).toMatchObject({
      cli: "claude",
      name: "Switchboard Gateway",
      baseUrl: "https://sb.example.test",
      options: { claudeAuthMode: "api_key" },
    });
    expect(codexBackend?.options).toEqual({ codexWireApi: "chat" });
    expect(JSON.stringify(store.listBackends())).not.toContain(OTHER_TOKEN);
    expect(await service.reveal({ id: claudeBackend?.id ?? "" })).toEqual({
      authToken: OTHER_TOKEN,
    });
    expect(store.getBackendSelection("claude")).toMatchObject({
      mode: "custom",
      backendId: claudeBackend?.id,
      officialSnapshot: JSON.stringify({ claudeModel: "official-model" }),
    });
    expect(store.getBackendSelection("codex")).toBeNull();
    expect(adapters.claude.customCalls).toEqual([]);
  });

  it("skips providers it cannot use and providers it already has", async () => {
    switchboard.current = exported({
      malformed: 1,
      profiles: [
        switchboardProfile(),
        switchboardProfile({ id: "sb-bad-url", baseUrl: "not a url" }),
        switchboardProfile({ id: "sb-no-token", authToken: "" }),
        switchboardProfile({ id: "sb-unknown-tool", cliId: "gemini" }),
        switchboardProfile({ id: "", name: "No id" }),
      ],
    });

    expect(await service.importSwitchboard({})).toEqual({ imported: 1, skipped: 5 });
    expect(await service.importSwitchboard({})).toEqual({ imported: 0, skipped: 6 });
    expect(store.backends.size).toBe(1);
  });

  it("keeps a choice already made in Chorus and points a repeat import at the existing backend", async () => {
    switchboard.current = exported({
      profiles: [switchboardProfile()],
      selections: { claude: { mode: "custom", profileId: "sb-1" } },
    });
    await service.importSwitchboard({});
    const imported = store.listBackends()[0];
    const own = await service.save({ cli: "claude", draft: draft({ name: "Mine" }) });
    store.saveBackendSelection({
      cli: "claude",
      mode: "custom",
      backendId: own.id,
      officialSnapshot: null,
      updatedAt: "2026-12-09T00:00:00.000Z",
    });

    await service.importSwitchboard({});

    expect(store.getBackendSelection("claude")?.backendId).toBe(own.id);
    expect(store.backends.has(imported?.id ?? "")).toBe(true);
  });

  it("says so when Switchboard has never saved anything", async () => {
    await expect(service.importSwitchboard({})).rejects.toThrow(/Switchboard state file/);
  });
});

describe("BackendService token rules", () => {
  it("never puts the plaintext token into any result except reveal", async () => {
    switchboard.current = exported({
      profiles: [switchboardProfile()],
      selections: { claude: { mode: "custom", profileId: "sb-1" } },
    });
    probeMessage = (token) => `Gateway echoed ${token}`;
    adapters.claude.captured = { claudeModel: "official-model" };

    const results: unknown[] = [];
    const created = await service.save({ cli: "claude", draft: draft() });
    results.push(created);
    results.push(
      await service.save({ cli: "claude", id: created.id, draft: draft({ name: "B" }) }),
    );
    results.push(
      await service.save({
        cli: "claude",
        id: created.id,
        draft: draft({ authToken: OTHER_TOKEN }),
      }),
    );
    results.push(await service.clone({ id: created.id }));
    results.push(await service.test({ id: created.id }));
    results.push(await service.useEverywhere({ cli: "claude", backendId: created.id }));
    results.push(await service.list({}));
    results.push(await service.importSwitchboard({}));
    results.push(await service.useEverywhere({ cli: "claude", backendId: null }));
    results.push(await service.remove({ id: created.id }));
    results.push(await service.list({}));

    const serialised = JSON.stringify(results);
    expect(serialised).not.toContain(TOKEN);
    expect(serialised).not.toContain(OTHER_TOKEN);
    expect(serialised.length).toBeGreaterThan(1_000);
  });

  it("never writes the plaintext token to a log line, whatever happens", async () => {
    switchboard.current = exported({ profiles: [switchboardProfile()] });
    const created = await service.save({ cli: "claude", draft: draft() });
    await service.save({ cli: "claude", id: created.id, draft: draft({ authToken: OTHER_TOKEN }) });
    await service.clone({ id: created.id });
    await service.test({ id: created.id });
    await service.reveal({ id: created.id });
    await service.useEverywhere({ cli: "claude", backendId: created.id });
    await service.importSwitchboard({});
    vault.failUnprotect = true;
    store.saveBackend({
      ...(store.getBackend(created.id) as StoredBackend),
      id: "fresh",
      tokenCipher: "sealed:eHg=",
    });
    await service.list({});
    await service.remove({ id: created.id });
    await expect(
      service.save({ cli: "claude", draft: draft({ baseUrl: "bad" }) }),
    ).rejects.toThrow();

    expect(logLines.length).toBeGreaterThan(5);
    for (const line of logLines) {
      expect(line).not.toContain(TOKEN);
      expect(line).not.toContain(OTHER_TOKEN);
    }
  });
});
