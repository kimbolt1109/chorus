import path from "node:path";

import type {
  AuthStatus,
  Backend,
  OfficialAccountSnapshot,
  WrittenBackend,
} from "@/domain/backends/backendModel.js";
import {
  applyCodexCustomProvider,
  applyCodexOfficialAccount,
  inspectCodexConfig,
  isCodexOnBackend,
} from "@/domain/backends/codexBackendConfig.js";
import type {
  AuthLaunchResult,
  CliAdapter,
  CliEnvironmentSnapshot,
  CommandRunner,
  KeepOfficialSettings,
} from "@/domain/backends/backendPorts.js";

import { readTextOrNull, writeTextAtomic } from "./atomicFile.js";
import { switchSettingsFile } from "./settingsSwitch.js";

export class CodexAdapter implements CliAdapter {
  readonly cliId = "codex" as const;
  private readonly configPath: string;
  private readonly authPath: string;
  private readonly runner: CommandRunner;

  constructor(userHome: string, runner: CommandRunner) {
    this.configPath = path.join(userHome, ".codex", "config.toml");
    this.authPath = path.join(userHome, ".codex", "auth.json");
    this.runner = runner;
  }

  async inspectEnvironment(): Promise<CliEnvironmentSnapshot> {
    const [versionRes, authRes, rawConfig, rawAuth] = await Promise.all([
      this.runner.run("codex", ["--version"]),
      this.runner.run("codex", ["login", "status"]),
      readTextOrNull(this.configPath),
      readTextOrNull(this.authPath),
    ]);

    const auth = parseCodexAuthStatus(authRes.stdout, authRes.stderr, rawAuth);
    const inspection = inspectCodexConfig(rawConfig);
    const detectedExternalOverride =
      inspection.modelProvider !== null
        ? `config.toml sets model_provider = "${inspection.modelProvider}"`
        : null;

    return {
      installed: versionRes.found,
      version: extractFirstLine(versionRes.stdout || versionRes.stderr),
      configPath: this.configPath,
      configExists: rawConfig !== null,
      auth,
      detectedExternalOverride,
    };
  }

  async applyOfficialAccount(
    snapshots: OfficialAccountSnapshot,
    written?: WrittenBackend | null,
  ): Promise<boolean> {
    const raw = await readTextOrNull(this.configPath);
    const updated = applyCodexOfficialAccount(raw, snapshots.codexModel, {
      lines: snapshots.codexLines,
      providerTables: snapshots.codexProviderTables,
      written,
    });
    await writeTextAtomic(this.configPath, updated, { createInitialBackup: true });
    return isCodexOnBackend(raw, written);
  }

  async applyCustomProvider(
    profile: Backend,
    alreadyInCustomMode: boolean,
    keep?: KeepOfficialSettings,
  ): Promise<OfficialAccountSnapshot> {
    return switchSettingsFile(
      this.configPath,
      (raw) => {
        const result = applyCodexCustomProvider(raw, profile, alreadyInCustomMode);
        const {
          capturedOfficialModel: codexModel,
          capturedOfficialLines: codexLines,
          capturedProviderTables: codexProviderTables,
        } = result;
        return {
          content: result.content,
          captured: {
            ...(codexModel === undefined ? {} : { codexModel }),
            ...(codexLines === undefined ? {} : { codexLines }),
            ...(codexProviderTables === undefined ? {} : { codexProviderTables }),
          },
        };
      },
      keep,
    );
  }

  async launchOfficialAuth(): Promise<AuthLaunchResult> {
    return this.runner.launchInteractiveAuth("Codex CLI Login", "codex login");
  }
}

function parseCodexAuthStatus(
  stdout: string,
  stderr: string,
  rawAuthJson: string | null,
): AuthStatus {
  const combined = `${stdout}\n${stderr}`.trim();
  const loggedInFromCli = /logged in/i.test(combined);

  let authMode: string | null = null;
  if (rawAuthJson !== null) {
    try {
      const parsed = JSON.parse(rawAuthJson) as Record<string, unknown>;
      if (typeof parsed.auth_mode === "string") {
        authMode = parsed.auth_mode;
      }
    } catch {
      // Ignore malformed auth.json
    }
  }

  if (loggedInFromCli || authMode !== null) {
    const label =
      authMode === "chatgpt" || /chatgpt/i.test(combined)
        ? "ChatGPT Account"
        : authMode === "apikey"
          ? "OpenAI API Key"
          : "OpenAI Account";
    return {
      loggedIn: true,
      accountLabel: label,
      planLabel: authMode,
      method: authMode ?? "chatgpt",
      rawSummary: extractFirstLine(combined) ?? `Signed in (${label})`,
    };
  }

  return {
    loggedIn: false,
    accountLabel: null,
    planLabel: null,
    method: null,
    rawSummary: "Not signed in to Codex",
  };
}

function extractFirstLine(text: string): string | null {
  const first = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  return first ?? null;
}
