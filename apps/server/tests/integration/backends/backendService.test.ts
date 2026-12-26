import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { BackendCli, BackendCliOverview } from "@chorus/core";
import { parse } from "jsonc-parser";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { BackendCliId } from "@/domain/backends/backendModel.js";
import type { CommandRunner, EndpointProber } from "@/domain/backends/backendPorts.js";
import { BackendService } from "@/domain/backends/backendService.js";
import type { TokenVault } from "@/domain/backends/tokenVault.js";
import type { Store } from "@/domain/persistence/store.js";
import { ClaudeAdapter } from "@/infrastructure/backends/claudeBackendAdapter.js";
import { CodexAdapter } from "@/infrastructure/backends/codexBackendAdapter.js";
import { DpapiTokenVault } from "@/infrastructure/backends/dpapiVault.js";
import { StaticEnvConflictDetector } from "@/infrastructure/backends/envConflictDetector.js";
import { OpenCodeAdapter } from "@/infrastructure/backends/opencodeBackendAdapter.js";
import { QwenAdapter } from "@/infrastructure/backends/qwenBackendAdapter.js";
import { FileSwitchboardSource } from "@/infrastructure/backends/switchboardImport.js";
import { openSqliteStore } from "@/infrastructure/persistence/sqliteStore.js";
import { configureLogging } from "@/lib/logger.js";

const TOKENS: Record<BackendCli, string> = {
  claude: "synthetic-claude-token-aaaa1111",
  codex: "synthetic-codex-token-bbbb2222",
  opencode: "synthetic-opencode-token-cccc3333",
  qwen: "synthetic-qwen-token-dddd4444",
};
const SWITCHBOARD_TOKEN = "synthetic-switchboard-token-eeee5555";
const OWNER_KEY = "synthetic-owner-key-ffff6666";

const NO_COMMANDS: CommandRunner = {
  run: () => Promise.resolve({ found: false, exitCode: null, stdout: "", stderr: "" }),
  launchInteractiveAuth: () => Promise.resolve({ command: "", launched: false, message: "" }),
};

const reversibleVault: TokenVault = {
  protect: (plain) => Promise.resolve(`sealed:${Buffer.from(plain, "utf8").toString("hex")}`),
  unprotect: (sealed) =>
    Promise.resolve(Buffer.from(sealed.slice("sealed:".length), "hex").toString("utf8")),
};

const CODEX_CONFIG = [
  "# my codex settings",
  'approval_policy = "never"',
  'model = "official-codex"',
  "",
  "# keep this note",
  "[mcp_servers.docs]",
  'command = "docs-server"',
  "",
].join("\n");

const OPENCODE_CONFIG = `{
  // my theme
  "theme": "dark", /* inline note */
  "model": "official/official-opencode",
  "keybinds": { "leader": "ctrl+x", },
}
`;

let home: string;
let dataDir: string;
let probes: Array<{ cliId: BackendCliId; authToken: string; endpointTested: string }>;
let opened: Store[];
let sequence: number;
let logLines: string[];

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "chorus-backends-home-"));
  dataDir = await mkdtemp(join(tmpdir(), "chorus-backends-data-"));
  probes = [];
  opened = [];
  sequence = 0;
  logLines = [];
  configureLogging({ level: "debug", sink: (line) => logLines.push(line) });

  await seed(".claude/settings.json", {
    theme: "dark",
    model: "official-claude",
    hooks: { PreToolUse: [] },
    env: { KEEP_ME: "1" },
  });
  await seedText(".codex/config.toml", CODEX_CONFIG);
  await seedText(".config/opencode/opencode.jsonc", OPENCODE_CONFIG);
  await seed(".qwen/settings.json", {
    theme: "light",
    model: { name: "official-qwen" },
    security: { auth: { selectedType: "qwen-oauth" } },
    mcpServers: { docs: { command: "docs-server" } },
  });
});

afterEach(async () => {
  configureLogging({ level: "info" });
  for (const line of logLines) {
    for (const token of [...Object.values(TOKENS), SWITCHBOARD_TOKEN, OWNER_KEY]) {
      expect(line).not.toContain(token);
    }
  }
  for (const store of opened) {
    try {
      store.close();
    } catch {
      // already closed by the test
    }
  }
  await rm(home, { recursive: true, force: true });
  await rm(dataDir, { recursive: true, force: true });
});

async function seedText(relativePath: string, content: string): Promise<void> {
  const target = join(home, ...relativePath.split("/"));
  await mkdir(join(target, ".."), { recursive: true });
  await writeFile(target, content, "utf8");
}

async function seed(relativePath: string, content: unknown): Promise<void> {
  await seedText(relativePath, JSON.stringify(content, null, 2));
}

async function readHome(relativePath: string): Promise<string> {
  return readFile(join(home, ...relativePath.split("/")), "utf8");
}

function dbPath(): string {
  return join(dataDir, "chorus.sqlite");
}

function openService(vault: TokenVault = reversibleVault): {
  service: BackendService;
  store: Store;
} {
  const store = openSqliteStore({ path: dbPath(), clock: () => "2026-12-09T00:00:00.000Z" });
  opened.push(store);
  const prober: EndpointProber = {
    testConnection: (input) => {
      const endpointTested = `${input.baseUrl}/models`;
      probes.push({ cliId: input.cliId, authToken: input.authToken, endpointTested });
      return Promise.resolve({
        ok: true,
        statusCode: 200,
        latencyMs: 5,
        endpointTested,
        message: "Reachable and authenticated (HTTP 200) in 5ms.",
      });
    },
  };
  const service = new BackendService({
    store,
    vault,
    adapters: {
      claude: new ClaudeAdapter(home, NO_COMMANDS),
      codex: new CodexAdapter(home, NO_COMMANDS),
      opencode: new OpenCodeAdapter(home, NO_COMMANDS),
      qwen: new QwenAdapter(home, NO_COMMANDS),
    },
    prober,
    envDetector: new StaticEnvConflictDetector([]),
    switchboard: new FileSwitchboardSource(home),
    clock: () => new Date(Date.UTC(2026, 11, 9, 0, 0, (sequence += 1))).toISOString(),
    newId: () => `backend-${(sequence += 1)}`,
  });
  return { service, store };
}

function draftFor(cli: BackendCli): Parameters<BackendService["save"]>[0]["draft"] {
  return {
    name: `${cli} gateway`,
    baseUrl: `https://${cli}.gateway.example.test`,
    modelName: `${cli}-gateway-model`,
    authToken: TOKENS[cli],
    maxContextLength: 64000,
  };
}

function overviewOf(clis: BackendCliOverview[], cli: BackendCli): BackendCliOverview {
  const found = clis.find((overview) => overview.cli === cli);
  if (found === undefined) {
    throw new Error(`no overview for ${cli}`);
  }
  return found;
}

describe("BackendService against temporary home folders", () => {
  it("saves, tests, switches every tool to its backend and back, keeping what it does not own", async () => {
    const { service } = openService();
    const results: unknown[] = [];
    const ids = {} as Record<BackendCli, string>;

    for (const cli of ["claude", "codex", "opencode", "qwen"] as const) {
      const saved = await service.save({ cli, draft: draftFor(cli) });
      results.push(saved);
      ids[cli] = saved.id;
      expect(saved.authTokenMasked).not.toContain(TOKENS[cli]);
      const tested = await service.test({ id: saved.id });
      results.push(tested);
      expect(tested.ok).toBe(true);
    }
    expect(probes.map((probe) => probe.authToken)).toEqual([
      TOKENS.claude,
      TOKENS.codex,
      TOKENS.opencode,
      TOKENS.qwen,
    ]);

    for (const cli of ["claude", "codex", "opencode", "qwen"] as const) {
      results.push(await service.useEverywhere({ cli, backendId: ids[cli] }));
    }
    const switched = await service.list({});
    results.push(switched);
    for (const cli of ["claude", "codex", "opencode", "qwen"] as const) {
      expect(overviewOf(switched.clis, cli).everywhere).toEqual({
        mode: "custom",
        backendId: ids[cli],
      });
    }

    const claudeInUse = JSON.parse(await readHome(".claude/settings.json")) as Record<
      string,
      unknown
    >;
    expect(claudeInUse["env"]).toMatchObject({
      KEEP_ME: "1",
      ANTHROPIC_BASE_URL: "https://claude.gateway.example.test",
      ANTHROPIC_AUTH_TOKEN: TOKENS.claude,
    });
    expect(claudeInUse["theme"]).toBe("dark");
    expect(claudeInUse["hooks"]).toEqual({ PreToolUse: [] });

    const codexInUse = await readHome(".codex/config.toml");
    expect(codexInUse).toContain("https://codex.gateway.example.test");
    expect(codexInUse).toContain("# my codex settings");
    expect(codexInUse).toContain("# keep this note");
    expect(codexInUse).toContain('approval_policy = "never"');
    expect(codexInUse).toContain('command = "docs-server"');

    const openCodeText = await readHome(".config/opencode/opencode.jsonc");
    const openCodeInUse = parse(openCodeText) as Record<string, unknown>;
    expect(openCodeText).toContain("// my theme");
    expect(openCodeText).toContain("/* inline note */");
    expect(openCodeInUse["theme"]).toBe("dark");
    expect(openCodeInUse["keybinds"]).toEqual({ leader: "ctrl+x" });
    expect(openCodeText).toContain("https://opencode.gateway.example.test");

    const qwenInUse = JSON.parse(await readHome(".qwen/settings.json")) as Record<string, unknown>;
    expect(qwenInUse["theme"]).toBe("light");
    expect(qwenInUse["mcpServers"]).toEqual({ docs: { command: "docs-server" } });
    expect(JSON.stringify(qwenInUse["providers"])).toContain("https://qwen.gateway.example.test");

    for (const cli of ["claude", "codex", "opencode", "qwen"] as const) {
      results.push(await service.useEverywhere({ cli, backendId: null }));
    }

    const claudeOfficial = JSON.parse(await readHome(".claude/settings.json")) as Record<
      string,
      unknown
    >;
    expect(claudeOfficial["model"]).toBe("official-claude");
    expect(claudeOfficial["env"]).toEqual({ KEEP_ME: "1" });
    expect(claudeOfficial["theme"]).toBe("dark");

    const codexOfficial = await readHome(".codex/config.toml");
    expect(codexOfficial).not.toContain("codex.gateway.example.test");
    expect(codexOfficial).toContain('model = "official-codex"');
    expect(codexOfficial).toContain("# my codex settings");
    expect(codexOfficial).toContain("# keep this note");
    expect(codexOfficial).toContain('command = "docs-server"');

    const openCodeOfficialText = await readHome(".config/opencode/opencode.jsonc");
    const openCodeOfficial = parse(openCodeOfficialText) as Record<string, unknown>;
    expect(openCodeOfficialText).not.toContain("opencode.gateway.example.test");
    expect(openCodeOfficialText).toContain("// my theme");
    expect(openCodeOfficial["model"]).toBe("official/official-opencode");
    expect(openCodeOfficial["theme"]).toBe("dark");

    const qwenOfficial = JSON.parse(await readHome(".qwen/settings.json")) as Record<
      string,
      unknown
    >;
    expect(qwenOfficial).toEqual({
      theme: "light",
      model: { name: "official-qwen" },
      security: { auth: { selectedType: "qwen-oauth" } },
      mcpServers: { docs: { command: "docs-server" } },
    });

    for (const cli of ["claude", "codex", "opencode", "qwen"] as const) {
      results.push(await service.remove({ id: ids[cli] }));
    }
    const emptied = await service.list({});
    results.push(emptied);
    expect(emptied.clis.flatMap((overview) => overview.backends)).toEqual([]);

    const serialised = JSON.stringify(results);
    for (const token of Object.values(TOKENS)) {
      expect(serialised).not.toContain(token);
    }
  });

  it("restores the official account when the backend in use is removed", async () => {
    const { service } = openService();
    const saved = await service.save({ cli: "claude", draft: draftFor("claude") });
    await service.useEverywhere({ cli: "claude", backendId: saved.id });

    await service.remove({ id: saved.id });

    const settings = JSON.parse(await readHome(".claude/settings.json")) as Record<string, unknown>;
    expect(settings["model"]).toBe("official-claude");
    expect(settings["env"]).toEqual({ KEEP_ME: "1" });
    const after = await service.list({});
    expect(overviewOf(after.clis, "claude").everywhere).toEqual({
      mode: "official",
      backendId: null,
    });
  });

  it("puts the owner's own gateway, key and provider back after a restart, and keeps them sealed", async () => {
    const claudeOwn = {
      theme: "dark",
      model: "opus",
      env: {
        KEEP_ME: "1",
        ANTHROPIC_BASE_URL: "https://corp.example.test",
        ANTHROPIC_AUTH_TOKEN: OWNER_KEY,
        ANTHROPIC_MODEL: "claude-opus-5-5",
        CLAUDE_CODE_MAX_CONTEXT_TOKENS: "500000",
      },
    };
    const codexOwn = [
      'model = "gpt-5.6"',
      'model_provider = "azure"',
      "model_context_window = 400000",
      "",
      "[model_providers.azure]",
      'name = "Azure"',
      "",
    ].join("\n");
    await seed(".claude/settings.json", claudeOwn);
    await seedText(".codex/config.toml", codexOwn);
    const first = openService();
    for (const cli of ["claude", "codex"] as const) {
      const one = await first.service.save({ cli, draft: draftFor(cli) });
      const two = await first.service.save({ cli, draft: { ...draftFor(cli), name: "Second" } });
      await first.service.useEverywhere({ cli, backendId: one.id });
      await first.service.useEverywhere({ cli, backendId: two.id });
    }
    expect(await readHome(".claude/settings.json")).not.toContain(OWNER_KEY);
    first.store.close();
    for (const file of [dbPath(), `${dbPath()}-wal`]) {
      const bytes = await readFile(file).catch(() => Buffer.alloc(0));
      expect(bytes.includes(Buffer.from(OWNER_KEY, "utf8"))).toBe(false);
    }

    const second = openService();
    await second.service.useEverywhere({ cli: "claude", backendId: null });
    await second.service.useEverywhere({ cli: "codex", backendId: null });

    expect(JSON.parse(await readHome(".claude/settings.json"))).toEqual(claudeOwn);
    expect(await readHome(".codex/config.toml")).toBe(codexOwn);
    expect(second.store.getBackendSelection("claude")?.officialSnapshot).toBeNull();
  });

  it("puts a Switchboard provider Uriel does not know back whole, and keeps its token sealed", async () => {
    const own = [
      'model = "kimi-k3"',
      'model_provider = "switchboard_old"',
      "",
      "[model_providers.switchboard_old]",
      'name = "Old"',
      `experimental_bearer_token = "${OWNER_KEY}"`,
      "",
    ].join("\n");
    await seedText(".codex/config.toml", own);
    const first = openService();
    const saved = await first.service.save({ cli: "codex", draft: draftFor("codex") });
    await first.service.useEverywhere({ cli: "codex", backendId: saved.id });
    expect(await readHome(".codex/config.toml")).not.toContain("switchboard_old");
    expect(first.store.getBackendSelection("codex")?.officialSnapshot).not.toContain(OWNER_KEY);
    first.store.close();

    await openService().service.useEverywhere({ cli: "codex", backendId: null });

    expect(await readHome(".codex/config.toml")).toBe(own);
  });

  it("keeps an address changed by hand away from the owner's key, and goes back when asked again", async () => {
    const own = {
      model: "opus",
      env: { ANTHROPIC_BASE_URL: "https://corp.example.test", ANTHROPIC_API_KEY: OWNER_KEY },
    };
    await seed(".claude/settings.json", own);
    const first = openService();
    const saved = await first.service.save({ cli: "claude", draft: draftFor("claude") });
    await first.service.useEverywhere({ cli: "claude", backendId: saved.id });
    const inUse = JSON.parse(await readHome(".claude/settings.json")) as typeof own;
    inUse.env.ANTHROPIC_BASE_URL = "https://claude.gateway.example.test/anthropic";
    await seed(".claude/settings.json", inUse);

    const kept = await first.service.useEverywhere({ cli: "claude", backendId: null });

    expect(kept).toMatchObject({ everywhere: { mode: "official" }, previousSetupSaved: true });
    expect(kept.externalOverride).toContain("https://claude.gateway.example.test/anthropic");
    expect(await readHome(".claude/settings.json")).not.toContain(OWNER_KEY);

    first.store.close();
    const second = openService();
    await second.service.useEverywhere({ cli: "claude", backendId: null });

    expect(JSON.parse(await readHome(".claude/settings.json"))).toEqual(own);
    expect(second.store.getBackendSelection("claude")?.officialSnapshot).toBeNull();
  });

  it("leaves the tool's file alone when it is not on a backend", async () => {
    const own = { env: { ANTHROPIC_BASE_URL: "https://corp.example.test" } };
    await seed(".claude/settings.json", own);
    const { service } = openService();

    await service.useEverywhere({ cli: "claude", backendId: null });

    expect(JSON.parse(await readHome(".claude/settings.json"))).toEqual(own);
  });

  it("stays on the owner's setup when the file cannot be changed", async () => {
    await seedText(".codex/config.toml", 'model = "gpt-5.6"\nnot a setting\n');
    const { service, store } = openService();
    const saved = await service.save({ cli: "codex", draft: draftFor("codex") });

    await expect(service.useEverywhere({ cli: "codex", backendId: saved.id })).rejects.toThrow(
      /config\.toml was not changed: line 2/,
    );

    expect(store.getBackendSelection("codex")?.mode ?? "official").toBe("official");
    expect(await readHome(".codex/config.toml")).toBe('model = "gpt-5.6"\nnot a setting\n');
  });

  it("keeps backends, tokens and the 'use everywhere' choice across a restart", async () => {
    const first = openService();
    const saved = await first.service.save({ cli: "codex", draft: draftFor("codex") });
    await first.service.useEverywhere({ cli: "codex", backendId: saved.id });
    first.store.close();

    const second = openService();
    const { clis } = await second.service.list({});

    expect(overviewOf(clis, "codex").everywhere).toEqual({ mode: "custom", backendId: saved.id });
    expect(overviewOf(clis, "codex").backends[0]).toMatchObject({
      id: saved.id,
      authTokenMasked: saved.authTokenMasked,
    });
    expect(await second.service.reveal({ id: saved.id })).toEqual({ authToken: TOKENS.codex });
    await second.service.useEverywhere({ cli: "codex", backendId: null });
    expect(await readHome(".codex/config.toml")).toContain('model = "official-codex"');
  });

  it("never writes a plaintext token into the database file", async () => {
    const { service, store } = openService();
    for (const cli of ["claude", "codex", "opencode", "qwen"] as const) {
      const saved = await service.save({ cli, draft: draftFor(cli) });
      await service.clone({ id: saved.id });
    }
    store.close();

    const files = [dbPath(), `${dbPath()}-wal`];
    for (const file of files) {
      const bytes = await readFile(file).catch(() => Buffer.alloc(0));
      for (const token of Object.values(TOKENS)) {
        expect(bytes.includes(Buffer.from(token, "utf8"))).toBe(false);
      }
    }
    expect((await readFile(dbPath())).length).toBeGreaterThan(0);
  });

  it("imports Switchboard's saved providers from the home folder", async () => {
    await seed(".switchboard/state.json", {
      version: 1,
      selections: {
        claude: { mode: "custom", profileId: "sb-1", updatedAt: "2026-12-01T00:00:00.000Z" },
      },
      profiles: [
        {
          id: "sb-1",
          cliId: "claude",
          name: "Switchboard Gateway",
          baseUrl: "https://sb.gateway.example.test",
          modelName: "sb-model",
          authToken: SWITCHBOARD_TOKEN,
          maxContextLength: 128000,
          claudeAuthMode: "api_key",
          createdAt: "2026-12-01T00:00:00.000Z",
          updatedAt: "2026-12-01T00:00:00.000Z",
        },
        { id: "sb-broken", cliId: "claude", name: "Broken" },
      ],
      officialSnapshots: { claudeModel: "official-claude" },
    });
    const { service } = openService();

    expect(await service.importSwitchboard({})).toEqual({ imported: 1, skipped: 1 });
    expect(await service.importSwitchboard({})).toEqual({ imported: 0, skipped: 2 });

    const { clis } = await service.list({});
    const claude = overviewOf(clis, "claude");
    expect(claude.backends).toHaveLength(1);
    expect(claude.backends[0]).toMatchObject({
      name: "Switchboard Gateway",
      claudeAuthMode: "api_key",
      hasAuthToken: true,
    });
    expect(claude.everywhere).toEqual({ mode: "custom", backendId: claude.backends[0]?.id });
    expect(JSON.stringify(clis)).not.toContain(SWITCHBOARD_TOKEN);
    expect(await service.reveal({ id: claude.backends[0]?.id ?? "" })).toEqual({
      authToken: SWITCHBOARD_TOKEN,
    });

    await service.useEverywhere({ cli: "claude", backendId: null });
    const settings = JSON.parse(await readHome(".claude/settings.json")) as Record<string, unknown>;
    expect(settings["model"]).toBe("official-claude");
  });

  it("says so when Switchboard has no saved state", async () => {
    const { service } = openService();

    await expect(service.importSwitchboard({})).rejects.toThrow(/Switchboard state file/);
  });

  it.runIf(process.platform === "win32")(
    "seals tokens with the real Windows vault and unseals them again after a restart",
    async () => {
      const first = openService(new DpapiTokenVault());
      const saved = await first.service.save({ cli: "claude", draft: draftFor("claude") });
      const sealed = first.store.getBackend(saved.id)?.tokenCipher ?? "";
      first.store.close();

      expect(sealed.length).toBeGreaterThan(0);
      expect(sealed).not.toContain(TOKENS.claude);

      const second = openService(new DpapiTokenVault());
      expect(await second.service.reveal({ id: saved.id })).toEqual({ authToken: TOKENS.claude });
      const { clis } = await second.service.list({});
      expect(overviewOf(clis, "claude").backends[0]?.authTokenMasked).toBe("synt••••1111");
    },
    120_000,
  );
});
