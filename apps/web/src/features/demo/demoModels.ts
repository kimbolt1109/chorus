import type { ModelInfo, Preferences, ProviderEntry, ShellSnapshot } from "@chorus/core";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const DEMO_EFFORTS: Record<string, ModelInfo["efforts"]> = {
  "opencode-go/muse-ember-1.1-free": ["minimal", "low", "medium", "high", "xhigh", "max"],
  "openrouter/qwen/qwen3.7-plus": ["none", "thinking"],
};

/** OpenCode files its catalogue by vendor: two the demo is signed in to and one it is not. */
const VENDORS = [
  {
    id: "opencode-go",
    label: "OpenCode Go",
    connected: true,
    models: ["muse-ember-1.1-free", "kimi-k2.5", "glm-5", "minimax-m2.5", "deepseek-v4-flash"],
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    connected: true,
    models: [
      "anthropic/claude-sonnet-5",
      "anthropic/claude-haiku-5",
      "google/gemini-4-flash",
      "google/gemini-4-neon",
      "meta-llama/llama-5-405b",
      "mistralai/codestral-3",
      "mistralai/mistral-large-3",
      "moonshotai/kimi-k2.5",
      "nvidia/nemotron-5-ultra",
      "openai/gpt-6.2-mini",
      "qwen/qwen3.7-coder",
      "qwen/qwen3.7-plus",
      "x-ai/grok-5-fast",
      "z-ai/glm-5",
    ],
  },
  {
    id: "alibaba-token-plan",
    label: "Alibaba Token Plan",
    connected: false,
    models: [
      "qwen3.7-max",
      "qwen3.7-plus",
      "qwen3-coder-plus",
      "qwen3-coder-flash",
      "qwen3-max-thinking",
    ],
  },
] as const;

/** An OpenCode entry as the real one looks: ids are `vendor/model`, `group` is the vendor. */
export function demoOpenCodeProvider(checkedAt: string): ProviderEntry {
  const models: ModelInfo[] = VENDORS.flatMap((vendor) =>
    vendor.models.map((name) => ({
      id: `${vendor.id}/${name}`,
      label: name,
      efforts: DEMO_EFFORTS[`${vendor.id}/${name}`] ?? [],
      quotaPool: null,
      group: vendor.id,
    })),
  );
  return {
    profile: {
      id: "opencode",
      label: "OpenCode",
      kind: "acp",
      flavor: "opencode",
      binaryPath: null,
      enabled: true,
      lean: false,
      maxConcurrentSessions: 2,
    },
    capabilities: {
      permissionModes: ["auto", "plan"],
      supportsInterrupt: true,
      supportsResume: true,
      supportsFork: false,
      supportsSteer: false,
      supportsModelSwitch: true,
      supportsModeSwitch: true,
      supportsApprovals: true,
      supportsQuestions: true,
      supportsSystemPromptAppend: false,
      supportsMcpInjection: true,
      supportsImages: true,
      streamsCommandOutput: true,
      hasBackgroundWork: false,
      reportsQuota: false,
    },
    status: {
      profileId: "opencode",
      installed: true,
      version: "2.5.1",
      signedIn: "yes",
      binaryPath: null,
      models,
      groups: VENDORS.map(({ id, label, connected }) => ({ id, label, connected })),
      warnings: [],
      checkedAt,
    },
    quota: null,
  };
}

/**
 * The demo workspace with OpenCode connected. `createDemoData` keeps its three tools (several
 * tests rely on which demo groups can run, and OpenCode is the reviewer of one of them); demo mode
 * and the model picker's tests add OpenCode on top.
 */
export function withDemoOpenCode(
  shell: ShellSnapshot,
  checkedAt = new Date().toISOString(),
): ShellSnapshot {
  return { ...shell, providers: [...shell.providers, demoOpenCodeProvider(checkedAt)] };
}

/** A few stars and uses so the picker shows its Favourites and Recent sections in demo mode. */
export function demoModelPreferences(
  now = Date.now(),
): Pick<Preferences, "favoriteModels" | "recentModels"> {
  const at = (offset: number) => new Date(now + offset).toISOString();
  return {
    favoriteModels: [
      { profileId: "claude", model: "opus-5.5" },
      { profileId: "opencode", model: "opencode-go/muse-ember-1.1-free" },
    ],
    recentModels: [
      { profileId: "codex", model: "gpt-6.2-sol", lastUsedAt: at(-2 * HOUR), uses: 7 },
      {
        profileId: "opencode",
        model: "openrouter/qwen/qwen3.7-coder",
        lastUsedAt: at(-DAY),
        uses: 3,
      },
      { profileId: "agy", model: "gemini-4-neon-high", lastUsedAt: at(-3 * DAY), uses: 2 },
    ],
  };
}
