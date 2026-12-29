import { z } from "zod";

/** The coding tools whose backend Chorus can switch (the Switchboard features). */
export const BackendCliSchema = z.enum(["claude", "codex", "opencode", "qwen"]);
export type BackendCli = z.infer<typeof BackendCliSchema>;

/** One option per tool; a backend only carries the one for its own tool. */
const backendOptions = {
  claudeAuthMode: z.enum(["auth_token", "api_key"]).optional(),
  codexWireApi: z.enum(["responses", "chat"]).optional(),
  openCodeProtocol: z.enum(["openai-compatible", "anthropic"]).optional(),
  qwenProtocol: z.enum(["openai", "openai-responses", "anthropic", "gemini"]).optional(),
  qwenAuthType: z.enum(["bearer", "api-key", "google-api-key"]).optional(),
};

/** A saved custom provider as clients see it. The token never leaves the host unmasked. */
export const BackendViewSchema = z.object({
  id: z.string().min(1),
  cli: BackendCliSchema,
  name: z.string().min(1),
  baseUrl: z.string().min(1),
  modelName: z.string().min(1),
  maxContextLength: z.number().int().positive().nullable(),
  authTokenMasked: z.string(),
  hasAuthToken: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
  ...backendOptions,
});
export type BackendView = z.infer<typeof BackendViewSchema>;

/** What the owner types to create a backend. */
export const BackendDraftSchema = z.object({
  name: z.string().min(1).max(80),
  baseUrl: z.string().min(1).max(2_000),
  modelName: z.string().min(1).max(200),
  /** Empty keeps the stored token when editing. */
  authToken: z.string().max(4_000),
  maxContextLength: z.number().int().positive().nullable(),
  ...backendOptions,
});
export type BackendDraft = z.infer<typeof BackendDraftSchema>;

export const BackendAuthStatusSchema = z.object({
  loggedIn: z.boolean(),
  accountLabel: z.string().nullable(),
  planLabel: z.string().nullable(),
  method: z.string().nullable(),
});
export type BackendAuthStatus = z.infer<typeof BackendAuthStatusSchema>;

/** Which backend a tool uses from any terminal ("Use everywhere"). */
export const BackendSelectionSchema = z.object({
  mode: z.enum(["official", "custom"]),
  backendId: z.string().nullable(),
});
export type BackendSelection = z.infer<typeof BackendSelectionSchema>;

export const BackendCliOverviewSchema = z.object({
  cli: BackendCliSchema,
  displayName: z.string(),
  installed: z.boolean(),
  version: z.string().nullable(),
  /** The tool's own settings file that "Use everywhere" edits. */
  configPath: z.string(),
  auth: BackendAuthStatusSchema,
  everywhere: BackendSelectionSchema,
  /**
   * True while the setup from before a backend is still saved although no backend is in use: the
   * settings file named another provider by the time it was asked for. Asking again puts it back.
   */
  previousSetupSaved: z.boolean().optional(),
  /** One plain sentence saying what the tool uses right now. */
  activeSummary: z.string(),
  /** Set when the settings file points at a provider Chorus did not write. */
  externalOverride: z.string().nullable(),
  /** Shell environment variables that would override the settings file. */
  envConflicts: z.array(z.object({ name: z.string(), detail: z.string() })),
  backends: z.array(BackendViewSchema),
});
export type BackendCliOverview = z.infer<typeof BackendCliOverviewSchema>;

export const BackendTestResultSchema = z.object({
  ok: z.boolean(),
  statusCode: z.number().int().nullable(),
  latencyMs: z.number().nonnegative(),
  endpointTested: z.string(),
  message: z.string(),
});
export type BackendTestResult = z.infer<typeof BackendTestResultSchema>;

/**
 * The backend RPC methods, as [params, result] schema pairs. `protocol/rpc.ts` registers them
 * under these names when the server handlers exist.
 */
export const BackendRpc = {
  "backends.list": [z.object({}), z.object({ clis: z.array(BackendCliOverviewSchema) })],
  /** Host only: refused for paired devices. */
  "backends.save": [
    z.object({ cli: BackendCliSchema, id: z.string().optional(), draft: BackendDraftSchema }),
    BackendViewSchema,
  ],
  /** Host only: refused for paired devices. */
  "backends.remove": [z.object({ id: z.string() }), z.object({})],
  /** Host only: refused for paired devices. */
  "backends.clone": [z.object({ id: z.string() }), BackendViewSchema],
  "backends.test": [z.object({ id: z.string() }), BackendTestResultSchema],
  /** Host only: refused for paired devices. */
  "backends.reveal": [z.object({ id: z.string() }), z.object({ authToken: z.string() })],
  /** Host only: refused for paired devices. A null backend puts the tool's previous setup back. */
  "backends.useEverywhere": [
    z.object({ cli: BackendCliSchema, backendId: z.string().nullable() }),
    BackendCliOverviewSchema,
  ],
  /** Host only: refused for paired devices. Opens a terminal that runs the tool's own sign-in. */
  "backends.signIn": [
    z.object({ cli: BackendCliSchema }),
    z.object({ launched: z.boolean(), message: z.string() }),
  ],
  /** Host only: refused for paired devices. */
  "backends.importSwitchboard": [
    z.object({}),
    z.object({ imported: z.number().int().nonnegative(), skipped: z.number().int().nonnegative() }),
  ],
} as const;
