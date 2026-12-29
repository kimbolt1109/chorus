export const BACKEND_CLI_IDS = ["claude", "codex", "opencode", "qwen"] as const;

export type BackendCliId = (typeof BACKEND_CLI_IDS)[number];

export type ClaudeAuthMode = "auth_token" | "api_key";
export type CodexWireApi = "responses" | "chat";
export type OpenCodeProtocol = "openai-compatible" | "anthropic";
export type QwenProtocol = "openai" | "openai-responses" | "anthropic" | "gemini";
export type QwenAuthType = "bearer" | "api-key" | "google-api-key";
export type SelectionMode = "official" | "custom";

export interface Backend {
  id: string;
  cliId: BackendCliId;
  name: string;
  baseUrl: string;
  modelName: string;
  authToken: string;
  maxContextLength: number | null;
  claudeAuthMode?: ClaudeAuthMode;
  codexWireApi?: CodexWireApi;
  openCodeProtocol?: OpenCodeProtocol;
  qwenProtocol?: QwenProtocol;
  qwenAuthType?: QwenAuthType;
  createdAt: string;
  updatedAt: string;
}

export interface MaskedBackend extends Omit<Backend, "authToken"> {
  authTokenMasked: string;
  hasAuthToken: boolean;
}

export interface BackendInput {
  name: string;
  baseUrl: string;
  modelName: string;
  authToken: string;
  maxContextLength: number | null;
  claudeAuthMode?: ClaudeAuthMode;
  codexWireApi?: CodexWireApi;
  openCodeProtocol?: OpenCodeProtocol;
  qwenProtocol?: QwenProtocol;
  qwenAuthType?: QwenAuthType;
}

export interface BackendUpdateInput {
  name?: string;
  baseUrl?: string;
  modelName?: string;
  authToken?: string;
  maxContextLength?: number | null;
  claudeAuthMode?: ClaudeAuthMode;
  codexWireApi?: CodexWireApi;
  openCodeProtocol?: OpenCodeProtocol;
  qwenProtocol?: QwenProtocol;
  qwenAuthType?: QwenAuthType;
}

export interface CliSelection {
  mode: SelectionMode;
  profileId: string | null;
  updatedAt: string;
}

/** The owner's own settings of one tool, as they were before a backend replaced them. */
export interface OfficialAccountSnapshot {
  claudeModel?: string | null;
  codexModel?: string | null;
  openCodeModel?: string | null;
  qwenModel?: string | null;
  qwenAuthType?: string | null;
  /** Claude Code's `env` values that a backend replaces. They can hold a key. */
  claudeEnv?: Record<string, unknown>;
  /** Codex's root lines that a backend replaces, word for word. */
  codexLines?: Record<string, string>;
  /** The tables of the Switchboard provider those lines name, word for word, token included. */
  codexProviderTables?: string;
}

/** What a backend put into a tool's settings, to tell it apart from the owner's own values. */
export type WrittenBackend = Pick<Backend, "baseUrl" | "modelName" | "maxContextLength">;

export interface BackendState {
  version: 1;
  selections: Record<BackendCliId, CliSelection>;
  profiles: Backend[];
  officialSnapshots: OfficialAccountSnapshot;
}

export interface AuthStatus {
  loggedIn: boolean;
  accountLabel: string | null;
  planLabel: string | null;
  method: string | null;
  rawSummary: string;
}

export interface EnvConflict {
  name: string;
  cliId: BackendCliId;
  detail: string;
}

export interface CliOverview {
  cliId: BackendCliId;
  displayName: string;
  command: string;
  installed: boolean;
  version: string | null;
  configPath: string;
  configExists: boolean;
  officialLabel: string;
  officialAuthCommand: string;
  auth: AuthStatus;
  selection: CliSelection;
  activeSummary: string;
  detectedExternalOverride: string | null;
  envConflicts: EnvConflict[];
  profiles: MaskedBackend[];
}

export interface ConnectionTestResult {
  ok: boolean;
  statusCode: number | null;
  latencyMs: number;
  endpointTested: string;
  message: string;
}

export interface BackendCliSpec {
  cliId: BackendCliId;
  displayName: string;
  command: string;
  officialLabel: string;
  officialAuthCommand: string;
  defaultBaseUrlPlaceholder: string;
  defaultModelPlaceholder: string;
  defaultContextLength: number;
}

export const BACKEND_CLI_SPECS: Record<BackendCliId, BackendCliSpec> = {
  claude: {
    cliId: "claude",
    displayName: "Claude Code",
    command: "claude",
    officialLabel: "Claude Account",
    officialAuthCommand: "claude auth login",
    defaultBaseUrlPlaceholder: "https://api.example.com/anthropic",
    defaultModelPlaceholder: "claude-sonnet-4-5",
    defaultContextLength: 200000,
  },
  codex: {
    cliId: "codex",
    displayName: "Codex CLI",
    command: "codex",
    officialLabel: "ChatGPT / OpenAI Account",
    officialAuthCommand: "codex login",
    defaultBaseUrlPlaceholder: "https://api.example.com/v1",
    defaultModelPlaceholder: "gpt-5.4",
    defaultContextLength: 200000,
  },
  opencode: {
    cliId: "opencode",
    displayName: "OpenCode",
    command: "opencode",
    officialLabel: "OpenCode Account",
    officialAuthCommand: "opencode auth login",
    defaultBaseUrlPlaceholder: "https://api.example.com/v1",
    defaultModelPlaceholder: "claude-sonnet-4-5",
    defaultContextLength: 128000,
  },
  qwen: {
    cliId: "qwen",
    displayName: "Qwen Code",
    command: "qwen",
    officialLabel: "Qwen Account",
    officialAuthCommand: "qwen",
    defaultBaseUrlPlaceholder: "https://api.example.com/v1",
    defaultModelPlaceholder: "qwen3-coder-plus",
    defaultContextLength: 128000,
  },
};

export function createBackendState(nowIso: string): BackendState {
  return {
    version: 1,
    selections: {
      claude: { mode: "official", profileId: null, updatedAt: nowIso },
      codex: { mode: "official", profileId: null, updatedAt: nowIso },
      opencode: { mode: "official", profileId: null, updatedAt: nowIso },
      qwen: { mode: "official", profileId: null, updatedAt: nowIso },
    },
    profiles: [],
    officialSnapshots: {},
  };
}
