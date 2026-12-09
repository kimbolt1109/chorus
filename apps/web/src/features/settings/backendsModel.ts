import {
  BackendDraftSchema,
  type BackendCli,
  type BackendCliOverview,
  type BackendDraft,
  type BackendTestResult,
  type BackendView,
} from "@chorus/core";

/** The four coding tools Switchboard switches, in the order the page lists them. */
export const CLI_ORDER: readonly BackendCli[] = ["claude", "codex", "opencode", "qwen"];

/** How long a revealed token stays on screen before it is dropped from component state. */
export const REVEAL_MS = 20_000;

export type OptionField =
  "claudeAuthMode" | "codexWireApi" | "openCodeProtocol" | "qwenProtocol" | "qwenAuthType";

interface OptionChoice {
  readonly value: string;
  readonly label: string;
}

interface OptionSpec {
  readonly label: string;
  readonly choices: readonly OptionChoice[];
  readonly fallback: string;
}

/** Labels and defaults for each per-tool option, as the contract names them. */
export const OPTION_SPECS: Record<OptionField, OptionSpec> = {
  claudeAuthMode: {
    label: "Token type",
    fallback: "auth_token",
    choices: [
      { value: "auth_token", label: "Auth token" },
      { value: "api_key", label: "API key" },
    ],
  },
  codexWireApi: {
    label: "Wire format",
    fallback: "responses",
    choices: [
      { value: "responses", label: "Responses" },
      { value: "chat", label: "Chat" },
    ],
  },
  openCodeProtocol: {
    label: "Protocol",
    fallback: "openai-compatible",
    choices: [
      { value: "openai-compatible", label: "OpenAI-compatible" },
      { value: "anthropic", label: "Anthropic" },
    ],
  },
  qwenProtocol: {
    label: "Protocol",
    fallback: "openai",
    choices: [
      { value: "openai", label: "OpenAI protocol" },
      { value: "openai-responses", label: "OpenAI Responses" },
      { value: "anthropic", label: "Anthropic protocol" },
      { value: "gemini", label: "Gemini protocol" },
    ],
  },
  qwenAuthType: {
    label: "Auth type",
    fallback: "bearer",
    choices: [
      { value: "bearer", label: "Bearer" },
      { value: "api-key", label: "API key" },
      { value: "google-api-key", label: "Google API key" },
    ],
  },
};

/** The option fields each tool carries on its backends. */
export const CLI_OPTION_FIELDS: Record<BackendCli, readonly OptionField[]> = {
  claude: ["claudeAuthMode"],
  codex: ["codexWireApi"],
  opencode: ["openCodeProtocol"],
  qwen: ["qwenProtocol", "qwenAuthType"],
};

/** The host part of a base URL, or the text as typed when it is not a URL. */
export function backendHost(baseUrl: string): string {
  try {
    return new URL(baseUrl).host;
  } catch {
    return baseUrl;
  }
}

/** "200,000 tokens", or null when no maximum context is set. */
export function formatContextLength(tokens: number | null): string | null {
  return tokens === null ? null : `${tokens.toLocaleString("en-US")} tokens`;
}

/** The option chips a backend shows, one per field its tool uses. */
export function backendOptionChips(backend: BackendView): string[] {
  return CLI_OPTION_FIELDS[backend.cli].map((field) => {
    const stored: string | undefined = backend[field];
    const value = stored ?? OPTION_SPECS[field].fallback;
    return OPTION_SPECS[field].choices.find((choice) => choice.value === value)?.label ?? value;
  });
}

/** "Tested just now", "Tested 4 minutes ago", "Tested yesterday". */
export function formatTestedAge(testedAt: number, now: number): string {
  const minutes = Math.floor((now - testedAt) / 60_000);
  if (minutes < 1) return "Tested just now";
  if (minutes < 60) return `Tested ${minutes} ${minutes === 1 ? "minute" : "minutes"} ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `Tested ${hours} ${hours === 1 ? "hour" : "hours"} ago`;
  if (hours < 48) return "Tested yesterday";
  return `Tested ${Math.floor(hours / 24)} days ago`;
}

/** The result chip text: the latency when reachable, the reason when not. */
export function testResultText(result: BackendTestResult): string {
  if (result.ok) {
    return `Reachable, token accepted · ${Math.round(result.latencyMs)} ms`;
  }
  return result.statusCode === null ? result.message : `${result.message} · ${result.statusCode}`;
}

/** True when this backend is the one the tool uses from any terminal. */
export function isInUseEverywhere(overview: BackendCliOverview, backendId: string): boolean {
  return overview.everywhere.mode === "custom" && overview.everywhere.backendId === backendId;
}

/**
 * The provider section's attention dot: a tool that is missing or signed out while Uriel
 * depends on it, an environment variable that overrides the settings file, or a failed test.
 */
export function providersNeedAttention(
  overviews: readonly BackendCliOverview[],
  failedTestIds: ReadonlySet<string>,
): boolean {
  return (
    overviews.some(
      (overview) =>
        overview.envConflicts.length > 0 ||
        overview.externalOverride !== null ||
        (overview.installed && !overview.auth.loggedIn),
    ) || [...failedTestIds].length > 0
  );
}

/** "3 imported, 1 skipped". */
export function formatImportResult(imported: number, skipped: number): string {
  return `${imported} imported, ${skipped} skipped`;
}

export interface BackendFormValues {
  readonly name: string;
  readonly baseUrl: string;
  readonly modelName: string;
  readonly authToken: string;
  readonly maxContext: string;
  readonly options: Readonly<Record<OptionField, string>>;
}

export function emptyBackendFormValues(cli: BackendCli): BackendFormValues {
  return {
    name: "",
    baseUrl: "",
    modelName: "",
    authToken: "",
    maxContext: "",
    options: defaultOptionValues(cli),
  };
}

/** Form values for editing a saved backend. The token stays empty: the stored one is kept. */
export function backendFormValues(backend: BackendView): BackendFormValues {
  const options = defaultOptionValues(backend.cli);
  const mutable: Partial<Record<OptionField, string>> = {};
  for (const field of CLI_OPTION_FIELDS[backend.cli]) {
    const stored: string | undefined = backend[field];
    if (stored !== undefined) mutable[field] = stored;
  }
  return {
    name: backend.name,
    baseUrl: backend.baseUrl,
    modelName: backend.modelName,
    authToken: "",
    maxContext: backend.maxContextLength === null ? "" : String(backend.maxContextLength),
    options: { ...options, ...mutable },
  };
}

function defaultOptionValues(cli: BackendCli): Record<OptionField, string> {
  const values = {} as Record<OptionField, string>;
  for (const field of CLI_OPTION_FIELDS[cli]) values[field] = OPTION_SPECS[field].fallback;
  return values;
}

export type DraftResult =
  | { readonly ok: true; readonly draft: BackendDraft }
  | { readonly ok: false; readonly field: string; readonly message: string };

const MAX_CONTEXT_MESSAGE = "Max context must be a positive whole number.";

const FIELD_MESSAGES: Record<string, string> = {
  name: "Enter a name for this backend.",
  baseUrl: "Enter the base URL, for example https://api.example.com/v1.",
  modelName: "Enter the model name.",
  authToken: "The token is too long.",
  maxContextLength: MAX_CONTEXT_MESSAGE,
};

/** Turns the form into the draft `backends.save` takes, or the first field that is wrong. */
export function draftFromValues(cli: BackendCli, values: BackendFormValues): DraftResult {
  let maxContextLength: number | null = null;
  const trimmedContext = values.maxContext.trim();
  if (trimmedContext !== "") {
    if (!/^\d+$/.test(trimmedContext) || Number(trimmedContext) <= 0) {
      return { ok: false, field: "maxContextLength", message: MAX_CONTEXT_MESSAGE };
    }
    maxContextLength = Number(trimmedContext);
  }

  const options: Partial<Record<OptionField, string>> = {};
  for (const field of CLI_OPTION_FIELDS[cli]) options[field] = values.options[field];

  const parsed = BackendDraftSchema.safeParse({
    name: values.name.trim(),
    baseUrl: values.baseUrl.trim(),
    modelName: values.modelName.trim(),
    authToken: values.authToken.trim(),
    maxContextLength,
    ...options,
  });
  if (parsed.success) return { ok: true, draft: parsed.data };

  const issue = parsed.error.issues[0];
  const field = String(issue?.path[0] ?? "");
  return {
    ok: false,
    field,
    message: FIELD_MESSAGES[field] ?? issue?.message ?? "Check this field.",
  };
}
