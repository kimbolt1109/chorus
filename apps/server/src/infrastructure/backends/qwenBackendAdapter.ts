import path from "node:path";

import type {
  AuthStatus,
  Backend,
  OfficialAccountSnapshot,
} from "@/domain/backends/backendModel.js";
import {
  applyQwenCustomProvider,
  applyQwenOfficialAccount,
  inspectQwenConfig,
} from "@/domain/backends/qwenBackendConfig.js";
import type {
  AuthLaunchResult,
  CliAdapter,
  CliEnvironmentSnapshot,
  CommandRunner,
  KeepOfficialSettings,
} from "@/domain/backends/backendPorts.js";

import { fileExists, readTextOrNull, writeTextAtomic } from "./atomicFile.js";
import { switchSettingsFile } from "./settingsSwitch.js";

export class QwenAdapter implements CliAdapter {
  readonly cliId = "qwen" as const;
  private readonly configPath: string;
  private readonly oauthCredsPath: string;
  private readonly runner: CommandRunner;

  constructor(userHome: string, runner: CommandRunner) {
    this.configPath = path.join(userHome, ".qwen", "settings.json");
    this.oauthCredsPath = path.join(userHome, ".qwen", "qoder_oauth_creds.json");
    this.runner = runner;
  }

  async inspectEnvironment(): Promise<CliEnvironmentSnapshot> {
    const [versionRes, rawConfig, hasOAuthFile] = await Promise.all([
      this.runner.run("qwen", ["--version"]),
      readTextOrNull(this.configPath),
      fileExists(this.oauthCredsPath),
    ]);

    const inspection = inspectQwenConfig(rawConfig);
    const auth = buildQwenAuthStatus(hasOAuthFile, inspection.authSelectedType);
    const detectedExternalOverride =
      inspection.switchboardProviders.length > 0
        ? `settings.json has Switchboard provider (${inspection.switchboardProviders[0]})`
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

  async applyOfficialAccount(snapshots: OfficialAccountSnapshot): Promise<boolean> {
    const raw = await readTextOrNull(this.configPath);
    const updated = applyQwenOfficialAccount(raw, snapshots.qwenModel, snapshots.qwenAuthType);
    await writeTextAtomic(this.configPath, updated, { createInitialBackup: true });
    return true;
  }

  async applyCustomProvider(
    profile: Backend,
    alreadyInCustomMode: boolean,
    keep?: KeepOfficialSettings,
  ): Promise<OfficialAccountSnapshot> {
    return switchSettingsFile(
      this.configPath,
      (raw) => {
        const result = applyQwenCustomProvider(raw, profile, alreadyInCustomMode);
        const { capturedOfficialModel: qwenModel, capturedOfficialAuthType: qwenAuthType } = result;
        return {
          content: result.content,
          captured: {
            ...(qwenModel === undefined ? {} : { qwenModel }),
            ...(qwenAuthType === undefined ? {} : { qwenAuthType }),
          },
        };
      },
      keep,
    );
  }

  async launchOfficialAuth(): Promise<AuthLaunchResult> {
    return this.runner.launchInteractiveAuth("Qwen Code Login (run /auth inside Qwen)", "qwen");
  }
}

function buildQwenAuthStatus(hasOAuthFile: boolean, authSelectedType: string | null): AuthStatus {
  if (hasOAuthFile || authSelectedType !== null) {
    return {
      loggedIn: true,
      accountLabel: authSelectedType ?? "Qwen OAuth Account",
      planLabel: hasOAuthFile ? "OAuth stored" : null,
      method: authSelectedType ?? "oauth",
      rawSummary: authSelectedType
        ? `Authenticated via ${authSelectedType}`
        : "Stored Qwen OAuth credentials found",
    };
  }

  return {
    loggedIn: false,
    accountLabel: null,
    planLabel: null,
    method: null,
    rawSummary: "Run qwen and use /auth to sign in",
  };
}

function extractFirstLine(text: string): string | null {
  const first = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  return first ?? null;
}
