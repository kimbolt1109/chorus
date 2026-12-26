import type {
  AuthStatus,
  Backend,
  BackendCliId,
  BackendState,
  ClaudeAuthMode,
  ConnectionTestResult,
  EnvConflict,
  OfficialAccountSnapshot,
  WrittenBackend,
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

/** Stores the owner's settings. It runs before the file changes, so nothing is lost if it fails. */
export type KeepOfficialSettings = (replaced: OfficialAccountSnapshot) => Promise<void>;

export interface CliAdapter {
  readonly cliId: BackendCliId;
  inspectEnvironment(): Promise<CliEnvironmentSnapshot>;
  /**
   * Puts the owner's settings back. `written` is the backend in use, null when it is unknown.
   * Resolves to false when the file names another provider by now, which then stays as it is.
   */
  applyOfficialAccount(
    snapshots: OfficialAccountSnapshot,
    written?: WrittenBackend | null,
  ): Promise<boolean>;
  applyCustomProvider(
    profile: Backend,
    alreadyInCustomMode: boolean,
    keep?: KeepOfficialSettings,
  ): Promise<OfficialAccountSnapshot>;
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
