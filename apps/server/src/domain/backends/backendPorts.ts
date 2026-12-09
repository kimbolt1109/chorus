import type {
  AuthStatus,
  Backend,
  BackendCliId,
  BackendState,
  ClaudeAuthMode,
  ConnectionTestResult,
  EnvConflict,
  OfficialAccountSnapshot,
} from "./backendModel.js";

export interface CliEnvironmentSnapshot {
  installed: boolean;
  version: string | null;
  configPath: string;
  configExists: boolean;
  auth: AuthStatus;
  detectedExternalOverride: string | null;
}

export interface AuthLaunchResult {
  command: string;
  launched: boolean;
  message: string;
}

export interface CommandResult {
  found: boolean;
  exitCode: number | null;
  stdout: string;
  stderr: string;
}

export interface CommandRunner {
  run(command: string, args: readonly string[], timeoutMs?: number): Promise<CommandResult>;
  launchInteractiveAuth(title: string, commandLine: string): Promise<AuthLaunchResult>;
}

export interface StateStore {
  load(): Promise<BackendState>;
  save(state: BackendState): Promise<void>;
}

export interface CliAdapter {
  readonly cliId: BackendCliId;
  inspectEnvironment(): Promise<CliEnvironmentSnapshot>;
  applyOfficialAccount(snapshots: OfficialAccountSnapshot): Promise<void>;
  applyCustomProvider(
    profile: Backend,
    alreadyInCustomMode: boolean,
  ): Promise<Partial<OfficialAccountSnapshot>>;
  launchOfficialAuth(): Promise<AuthLaunchResult>;
}

export interface EndpointProber {
  testConnection(input: {
    cliId: BackendCliId;
    baseUrl: string;
    authToken: string;
    modelName: string;
    claudeAuthMode?: ClaudeAuthMode;
  }): Promise<ConnectionTestResult>;
}

export interface EnvConflictDetector {
  detectForCli(cliId: BackendCliId): EnvConflict[];
}
