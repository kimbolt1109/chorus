import {
  GroupPolicySchema,
  type BackendCli,
  type BackendCliOverview,
  type BackendDraft,
  type BackendTestResult,
  type BackendView,
  type Group,
  type GroupMember,
  type ModelScorecardEntry,
  type Preferences,
  type Seat,
  type Strength,
} from "@chorus/core";

/*
 * Demo answers for the Providers and backends and Groups pages. Every token here is an obvious
 * fake: the masks, the revealed value and the tests are invented, and nothing reaches a tool's
 * settings file.
 */

const DEMO_TOKEN = "sk-demo-not-a-real-token";
const DEMO_MASK = "sk-••••••demo";
const CREATED = "2026-12-01T09:00:00.000Z";

function backend(
  id: string,
  cli: BackendCli,
  name: string,
  baseUrl: string,
  modelName: string,
  maxContextLength: number | null,
  options: Partial<
    Pick<
      BackendView,
      "claudeAuthMode" | "codexWireApi" | "openCodeProtocol" | "qwenProtocol" | "qwenAuthType"
    >
  >,
): BackendView {
  return {
    id,
    cli,
    name,
    baseUrl,
    modelName,
    maxContextLength,
    authTokenMasked: DEMO_MASK,
    hasAuthToken: true,
    createdAt: CREATED,
    updatedAt: CREATED,
    ...options,
  };
}

function initialClis(): BackendCliOverview[] {
  return [
    {
      cli: "claude",
      displayName: "Claude Code",
      installed: true,
      version: "2.1.37",
      configPath: "~/.claude/settings.json",
      auth: {
        loggedIn: true,
        accountLabel: "mira@ledgerline.dev",
        planLabel: "Max 5x",
        method: "claude.ai",
      },
      everywhere: { mode: "official", backendId: null },
      activeSummary: "Your account. Uriel has written nothing to its settings file.",
      externalOverride: null,
      envConflicts: [],
      backends: [
        backend(
          "demo-glm",
          "claude",
          "GLM 5.2 on Z.ai",
          "https://api.z.ai/api/anthropic",
          "glm-5.2",
          200_000,
          {
            claudeAuthMode: "api_key",
          },
        ),
        backend(
          "demo-deepseek-anthropic",
          "claude",
          "DeepSeek, Anthropic endpoint",
          "https://api.deepseek.com/anthropic",
          "deepseek-v4.1-flash",
          128_000,
          {
            claudeAuthMode: "auth_token",
          },
        ),
      ],
    },
    {
      cli: "codex",
      displayName: "Codex",
      installed: true,
      version: "0.84.0",
      configPath: "~/.codex/config.toml",
      auth: { loggedIn: true, accountLabel: null, planLabel: "ChatGPT Plus", method: "chatgpt" },
      everywhere: { mode: "custom", backendId: "demo-azure" },
      activeSummary: "Azure OpenAI gateway. Its token is written in the settings file.",
      externalOverride: null,
      envConflicts: [],
      backends: [
        backend(
          "demo-azure",
          "codex",
          "Azure OpenAI gateway",
          "https://ledgerline-ai.openai.azure.com/openai",
          "gpt-6.2-sol",
          400_000,
          {
            codexWireApi: "responses",
          },
        ),
        backend(
          "demo-openrouter",
          "codex",
          "OpenRouter",
          "https://openrouter.ai/api/v1",
          "anthropic/claude-sonnet-5.5",
          null,
          {
            codexWireApi: "chat",
          },
        ),
      ],
    },
    {
      cli: "opencode",
      displayName: "OpenCode",
      installed: true,
      version: "1.3.8",
      configPath: "~/.config/opencode/opencode.jsonc",
      auth: { loggedIn: false, accountLabel: null, planLabel: null, method: null },
      everywhere: { mode: "official", backendId: null },
      activeSummary: "OpenCode's own provider settings.",
      externalOverride: null,
      envConflicts: [
        {
          name: "OPENCODE_CONFIG_CONTENT",
          detail: "Set in the shell. It wins over the settings file.",
        },
      ],
      backends: [
        backend(
          "demo-opencode-deepseek",
          "opencode",
          "DeepSeek V4.1 Flash",
          "https://api.deepseek.com",
          "deepseek-v4.1-flash",
          128_000,
          {
            openCodeProtocol: "openai-compatible",
          },
        ),
      ],
    },
    {
      cli: "qwen",
      displayName: "Qwen Code",
      installed: false,
      version: null,
      configPath: "~/.qwen/settings.json",
      auth: { loggedIn: false, accountLabel: null, planLabel: null, method: null },
      everywhere: { mode: "official", backendId: null },
      activeSummary: "Qwen Code is not installed, so nothing is in effect.",
      externalOverride: null,
      envConflicts: [],
      backends: [
        backend(
          "demo-dashscope",
          "qwen",
          "Qwen3 Coder on DashScope",
          "https://dashscope.aliyuncs.com/compatible-mode/v1",
          "qwen3-coder-plus",
          1_000_000,
          {
            qwenProtocol: "openai",
            qwenAuthType: "bearer",
          },
        ),
      ],
    },
  ];
}

const testResults = new Map<string, BackendTestResult>([
  [
    "demo-glm",
    { ok: true, statusCode: 200, latencyMs: 212, endpointTested: "api.z.ai", message: "Reachable" },
  ],
  [
    "demo-deepseek-anthropic",
    {
      ok: false,
      statusCode: 401,
      latencyMs: 96,
      endpointTested: "api.deepseek.com",
      message: "Token rejected",
    },
  ],
  [
    "demo-azure",
    {
      ok: true,
      statusCode: 200,
      latencyMs: 148,
      endpointTested: "ledgerline-ai.openai.azure.com",
      message: "Reachable",
    },
  ],
  [
    "demo-opencode-deepseek",
    {
      ok: true,
      statusCode: 200,
      latencyMs: 305,
      endpointTested: "api.deepseek.com",
      message: "Reachable",
    },
  ],
]);

let clis: BackendCliOverview[] = initialClis();
let counter = 0;

function findCli(cli: BackendCli): BackendCliOverview | undefined {
  return clis.find((overview) => overview.cli === cli);
}

function everywhereSummary(
  overview: BackendCliOverview,
  backendId: string | null,
): BackendCliOverview {
  const saved = overview.backends.find((candidate) => candidate.id === backendId);
  if (backendId === null || saved === undefined) {
    return {
      ...overview,
      everywhere: { mode: "official", backendId: null },
      activeSummary: "Your account. Uriel has written nothing to its settings file.",
    };
  }
  return {
    ...overview,
    everywhere: { mode: "custom", backendId },
    activeSummary: `${saved.name}. Its token is written in the settings file.`,
  };
}

/** Answers one backends RPC or the scorecard, or undefined when the demo does not cover it. */
export function demoBackendCall(
  method: string,
  params: Record<string, unknown>,
): unknown | undefined {
  switch (method) {
    case "backends.list":
      return { clis };
    case "backends.save": {
      const cli = params.cli as BackendCli;
      const draft = params.draft as BackendDraft;
      const overview = findCli(cli);
      if (overview === undefined) return undefined;
      const existing =
        typeof params.id === "string"
          ? overview.backends.find((item) => item.id === params.id)
          : undefined;
      if (typeof params.id === "string" && existing === undefined) return undefined;
      const { authToken, name, baseUrl, modelName, maxContextLength, ...options } = draft;
      const hasToken = authToken !== "" || (existing?.hasAuthToken ?? false);
      counter += 1;
      const saved: BackendView = {
        id: existing?.id ?? `demo-saved-${counter}`,
        cli,
        name,
        baseUrl,
        modelName,
        maxContextLength,
        authTokenMasked: hasToken ? DEMO_MASK : "",
        hasAuthToken: hasToken,
        createdAt: existing?.createdAt ?? new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        ...options,
      };
      clis = clis.map((item) =>
        item.cli !== cli
          ? item
          : {
              ...item,
              backends: existing
                ? item.backends.map((candidate) => (candidate.id === saved.id ? saved : candidate))
                : [...item.backends, saved],
            },
      );
      return saved;
    }
    case "backends.remove": {
      const id = String(params.id ?? "");
      clis = clis.map((overview) => {
        if (!overview.backends.some((item) => item.id === id)) return overview;
        const next = { ...overview, backends: overview.backends.filter((item) => item.id !== id) };
        return overview.everywhere.backendId === id ? everywhereSummary(next, null) : next;
      });
      return {};
    }
    case "backends.clone": {
      const id = String(params.id ?? "");
      const source = clis.flatMap((overview) => overview.backends).find((item) => item.id === id);
      if (source === undefined) return undefined;
      counter += 1;
      const copy: BackendView = {
        ...source,
        id: `demo-copy-${counter}`,
        name: `${source.name} copy`,
        updatedAt: new Date().toISOString(),
      };
      clis = clis.map((overview) =>
        overview.cli === source.cli
          ? { ...overview, backends: [...overview.backends, copy] }
          : overview,
      );
      return copy;
    }
    case "backends.test": {
      const id = String(params.id ?? "");
      return (
        testResults.get(id) ?? {
          ok: true,
          statusCode: 200,
          latencyMs: 180,
          endpointTested: "demo",
          message: "Reachable",
        }
      );
    }
    case "backends.reveal":
      return { authToken: DEMO_TOKEN };
    case "backends.useEverywhere": {
      const cli = params.cli as BackendCli;
      const overview = findCli(cli);
      if (overview === undefined) return undefined;
      const backendId = typeof params.backendId === "string" ? params.backendId : null;
      const updated = everywhereSummary(overview, backendId);
      clis = clis.map((item) => (item.cli === cli ? updated : item));
      return updated;
    }
    case "backends.signIn": {
      const overview = findCli(params.cli as BackendCli);
      return {
        launched: true,
        message: `Opened a terminal to sign in to ${overview?.displayName ?? "the tool"}.`,
      };
    }
    case "backends.importSwitchboard":
      return { imported: 2, skipped: 1 };
    case "orchestration.scorecard":
      return { entries: demoScorecard() };
    default:
      return undefined;
  }
}

function demoScorecard(): ModelScorecardEntry[] {
  return [
    {
      profileId: "claude",
      model: "opus-5.5",
      tasksCompleted: 41,
      firstPassCount: 36,
      firstPassRate: 36 / 41,
      averageScore: 91.2,
      totalTurns: 118,
    },
    {
      profileId: "codex",
      model: "gpt-6.2-sol",
      tasksCompleted: 38,
      firstPassCount: 31,
      firstPassRate: 31 / 38,
      averageScore: 88.4,
      totalTurns: 129,
    },
    {
      profileId: "claude",
      model: "sonnet-5.5",
      tasksCompleted: 57,
      firstPassCount: 42,
      firstPassRate: 42 / 57,
      averageScore: 85.1,
      totalTurns: 171,
    },
    {
      profileId: "agy",
      model: "gemini-4-neon-high",
      tasksCompleted: 19,
      firstPassCount: 11,
      firstPassRate: 11 / 19,
      averageScore: 78.6,
      totalTurns: 74,
    },
  ];
}

function member(
  id: string,
  profileId: string,
  model: string,
  seats: Seat[],
  strength: Strength,
  effort?: "high" | "medium",
): GroupMember {
  return {
    id,
    ref: effort === undefined ? { profileId, model } : { profileId, model, effort },
    seats,
    strength,
    lens: null,
  };
}

/** Two saved groups, so the Groups page opens on the same shape the prototype shows. */
export function demoGroupPreferences(): Pick<Preferences, "groups" | "defaultGroupId"> {
  const balanced: Group = {
    id: "demo-balanced",
    name: "Balanced",
    members: [
      member("demo-m-opus", "claude", "opus-5.5", ["lead", "judge", "voice"], "heavy", "high"),
      member("demo-m-sonnet", "claude", "sonnet-5.5", ["builder"], "standard", "medium"),
      member(
        "demo-m-codex",
        "codex",
        "gpt-6.2-sol",
        ["builder", "reviewer", "voice"],
        "heavy",
        "high",
      ),
      member("demo-m-gemini", "agy", "gemini-4-neon-high", ["builder", "voice"], "standard"),
    ],
    policy: GroupPolicySchema.parse({}),
    advancedRouting: null,
  };
  const economy: Group = {
    id: "demo-economy",
    name: "Economy",
    members: [
      member(
        "demo-e-sonnet",
        "claude",
        "sonnet-5.5",
        ["lead", "builder", "judge"],
        "standard",
        "medium",
      ),
      member("demo-e-codex", "codex", "gpt-6.2-sol", ["reviewer", "voice"], "heavy", "high"),
    ],
    policy: GroupPolicySchema.parse({ maxParallel: 2, reviewersPerTask: 1, maxReviewRounds: 2 }),
    advancedRouting: null,
  };
  return { groups: [balanced, economy], defaultGroupId: balanced.id };
}
