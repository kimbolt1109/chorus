import path from "node:path";

import type {
  AuthStatus,
  Backend,
  OfficialAccountSnapshot,
} from "@/domain/backends/backendModel.js";
import {
  applyOpenCodeCustomProvider,
  applyOpenCodeOfficialAccount,
  inspectOpenCodeConfig,
} from "@/domain/backends/opencodeBackendConfig.js";
import type {
  AuthLaunchResult,
  CliAdapter,
  CliEnvironmentSnapshot,
  CommandRunner,
  KeepOfficialSettings,
} from "@/domain/backends/backendPorts.js";

import { fileExists, readTextOrNull, writeTextAtomic } from "./atomicFile.js";
import { switchSettingsFile } from "./settingsSwitch.js";

export class OpenCodeAdapter implements CliAdapter {
  readonly cliId = "opencode" as const;
  private readonly jsoncPath: string;
  private readonly jsonFallbackPath: string;
  private readonly runner: CommandRunner;

  constructor(userHome: string, runner: CommandRunner) {
    const dir = path.join(userHome, ".config", "opencode");
    this.jsoncPath = path.join(dir, "opencode.jsonc");
    this.jsonFallbackPath = path.join(dir, "opencode.json");
    this.runner = runner;
  }

  async inspectEnvironment(): Promise<CliEnvironmentSnapshot> {
    const activeConfigPath = await this.resolveConfigPath();
    const [versionRes, authRes, rawConfig] = await Promise.all([
      this.runner.run("opencode", ["--version"]),
      this.runner.run("opencode", ["auth", "list"]),
      readTextOrNull(activeConfigPath),
    ]);

    const auth = parseOpenCodeAuthList(authRes.stdout);
    const inspection = inspectOpenCodeConfig(rawConfig);
    const detectedExternalOverride =
      inspection.switchboardProviders.length > 0
        ? `opencode.jsonc has Switchboard provider (${inspection.switchboardProviders[0]})`
        : null;

    return {
      installed: versionRes.found,
      version: extractFirstLine(versionRes.stdout || versionRes.stderr),
      configPath: activeConfigPath,
      configExists: rawConfig !== null,
      auth,
      detectedExternalOverride,
    };
  }

  async applyOfficialAccount(snapshots: OfficialAccountSnapshot): Promise<boolean> {
    const activeConfigPath = await this.resolveConfigPath();
    const raw = await readTextOrNull(activeConfigPath);
    const updated = applyOpenCodeOfficialAccount(raw, snapshots.openCodeModel);
    await writeTextAtomic(activeConfigPath, updated, { createInitialBackup: true });
    return true;
  }

  async applyCustomProvider(
    profile: Backend,
    alreadyInCustomMode: boolean,
    keep?: KeepOfficialSettings,
  ): Promise<OfficialAccountSnapshot> {
    const activeConfigPath = await this.resolveConfigPath();
    return switchSettingsFile(
      activeConfigPath,
      (raw) => {
        const result = applyOpenCodeCustomProvider(raw, profile, alreadyInCustomMode);
        const { capturedOfficialModel: openCodeModel } = result;
        return {
          content: result.content,
          captured: openCodeModel === undefined ? {} : { openCodeModel },
        };
      },
      keep,
    );
  }

  async launchOfficialAuth(): Promise<AuthLaunchResult> {
    return this.runner.launchInteractiveAuth("OpenCode Login", "opencode auth login");
  }

  private async resolveConfigPath(): Promise<string> {
    if (await fileExists(this.jsoncPath)) {
      return this.jsoncPath;
    }
    if (await fileExists(this.jsonFallbackPath)) {
      return this.jsonFallbackPath;
    }
    return this.jsoncPath;
  }
}

function parseOpenCodeAuthList(stdout: string): AuthStatus {
  const lines = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  const storedLines = lines.filter((line) => /\bstored\b|\benvironment\b/i.test(line));
  const openCodeLine = storedLines.find((line) => /^opencode\b/i.test(line));

  if (openCodeLine) {
    return {
      loggedIn: true,
      accountLabel: "OpenCode Personal",
      planLabel: `${storedLines.length} integrations`,
      method: "opencode-auth",
      rawSummary: `${storedLines.length} authenticated OpenCode integrations`,
    };
  }

  if (storedLines.length > 0) {
    return {
      loggedIn: true,
      accountLabel: `${storedLines.length} saved integrations`,
      planLabel: null,
      method: "opencode-auth",
      rawSummary: `${storedLines.length} saved integrations via opencode auth`,
    };
  }

  return {
    loggedIn: false,
    accountLabel: null,
    planLabel: null,
    method: null,
    rawSummary: "No authenticated OpenCode integrations found",
  };
}

function extractFirstLine(text: string): string | null {
  const first = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  return first ?? null;
}
