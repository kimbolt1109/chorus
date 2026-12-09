import path from "node:path";

import type {
  AuthStatus,
  Backend,
  OfficialAccountSnapshot,
} from "@/domain/backends/backendModel.js";
import {
  applyClaudeCustomProvider,
  applyClaudeOfficialAccount,
  inspectClaudeConfig,
} from "@/domain/backends/claudeBackendConfig.js";
import type {
  AuthLaunchResult,
  CliAdapter,
  CliEnvironmentSnapshot,
  CommandRunner,
} from "@/domain/backends/backendPorts.js";

import { fileExists, readTextOrNull, writeTextAtomic } from "./atomicFile.js";

interface ClaudeAuthJson {
  loggedIn?: boolean;
  authMethod?: string;
  email?: string;
  planTier?: string;
  subscriptionType?: string;
  storedClaudeAiLogin?: boolean;
}

export class ClaudeAdapter implements CliAdapter {
  readonly cliId = "claude" as const;
  private readonly configPath: string;
  private readonly credentialsPath: string;
  private readonly runner: CommandRunner;

  constructor(userHome: string, runner: CommandRunner) {
    this.configPath = path.join(userHome, ".claude", "settings.json");
    this.credentialsPath = path.join(userHome, ".claude", ".credentials.json");
    this.runner = runner;
  }

  async inspectEnvironment(): Promise<CliEnvironmentSnapshot> {
    const [versionRes, authRes, rawConfig, hasCredsFile] = await Promise.all([
      this.runner.run("claude", ["--version"]),
      this.runner.run("claude", ["auth", "status"]),
      readTextOrNull(this.configPath),
      fileExists(this.credentialsPath),
    ]);

    const auth = parseClaudeAuthStatus(authRes.stdout, hasCredsFile);
    const inspection = inspectClaudeConfig(rawConfig);
    const detectedExternalOverride = inspection.hasCustomProvider
      ? `settings.json overrides Anthropic endpoint (${inspection.baseUrl ?? "custom token"})`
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

  async applyOfficialAccount(snapshots: OfficialAccountSnapshot): Promise<void> {
    const raw = await readTextOrNull(this.configPath);
    const updated = applyClaudeOfficialAccount(raw, snapshots.claudeModel);
    await writeTextAtomic(this.configPath, updated, { createInitialBackup: true });
  }

  async applyCustomProvider(
    profile: Backend,
    alreadyInCustomMode: boolean,
  ): Promise<Partial<OfficialAccountSnapshot>> {
    const raw = await readTextOrNull(this.configPath);
    const result = applyClaudeCustomProvider(raw, profile, alreadyInCustomMode);
    await writeTextAtomic(this.configPath, result.content, { createInitialBackup: true });
    return result.capturedOfficialModel !== undefined
      ? { claudeModel: result.capturedOfficialModel }
      : {};
  }

  async launchOfficialAuth(): Promise<AuthLaunchResult> {
    return this.runner.launchInteractiveAuth("Claude Code Login", "claude auth login");
  }
}

function parseClaudeAuthStatus(stdout: string, hasCredsFile: boolean): AuthStatus {
  if (stdout.trim().length > 0) {
    try {
      const parsed = JSON.parse(stdout) as ClaudeAuthJson;
      const loggedIn = Boolean(parsed.loggedIn || parsed.storedClaudeAiLogin);
      const email = typeof parsed.email === "string" ? parsed.email : null;
      const plan =
        typeof parsed.planTier === "string"
          ? parsed.planTier
          : typeof parsed.subscriptionType === "string"
            ? parsed.subscriptionType
            : null;
      const method = typeof parsed.authMethod === "string" ? parsed.authMethod : null;

      return {
        loggedIn,
        accountLabel: email,
        planLabel: plan,
        method,
        rawSummary: loggedIn
          ? [email ?? "Claude Account", plan ? `(${plan})` : null].filter(Boolean).join(" ")
          : "Not signed in to Claude account",
      };
    } catch {
      // Fall through to credentials check
    }
  }

  if (hasCredsFile) {
    return {
      loggedIn: true,
      accountLabel: "Stored Claude credentials",
      planLabel: null,
      method: "claude.ai",
      rawSummary: "Stored Claude OAuth credentials found",
    };
  }

  return {
    loggedIn: false,
    accountLabel: null,
    planLabel: null,
    method: null,
    rawSummary: "Not signed in to Claude account",
  };
}

function extractFirstLine(text: string): string | null {
  const first = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  return first ?? null;
}
