import type { BackendCliId, EnvConflict } from "@/domain/backends/backendModel.js";
import type { EnvConflictDetector } from "@/domain/backends/backendPorts.js";

const CLI_ENV_CONFLICTS: Record<BackendCliId, ReadonlyArray<{ name: string; detail: string }>> = {
  claude: [
    {
      name: "ANTHROPIC_BASE_URL",
      detail: "Shell environment variable overrides ~/.claude/settings.json base URL.",
    },
    {
      name: "ANTHROPIC_AUTH_TOKEN",
      detail: "Shell environment variable overrides ~/.claude/settings.json auth token.",
    },
    {
      name: "ANTHROPIC_API_KEY",
      detail: "Shell environment variable overrides Claude OAuth account login.",
    },
    {
      name: "ANTHROPIC_MODEL",
      detail: "Shell environment variable overrides the configured Claude model.",
    },
    {
      name: "CLAUDE_CODE_MAX_CONTEXT_TOKENS",
      detail: "Shell environment variable overrides max context window in settings.json.",
    },
  ],
  codex: [
    {
      name: "OPENAI_BASE_URL",
      detail: "Shell environment variable may override ~/.codex/config.toml provider URL.",
    },
    {
      name: "OPENAI_API_KEY",
      detail: "Shell environment variable may take precedence over ChatGPT OAuth.",
    },
    {
      name: "CODEX_API_KEY",
      detail: "Shell environment variable overrides Codex account authentication.",
    },
  ],
  opencode: [],
  qwen: [],
};

export class StaticEnvConflictDetector implements EnvConflictDetector {
  private readonly presentKeys: ReadonlySet<string>;

  constructor(presentEnvKeys: readonly string[]) {
    this.presentKeys = new Set(presentEnvKeys);
  }

  detectForCli(cliId: BackendCliId): EnvConflict[] {
    return CLI_ENV_CONFLICTS[cliId]
      .filter((entry) => this.presentKeys.has(entry.name))
      .map((entry) => ({
        name: entry.name,
        cliId,
        detail: entry.detail,
      }));
  }
}
