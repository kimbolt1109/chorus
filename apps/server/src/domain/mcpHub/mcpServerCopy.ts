import { isRecord, type McpRequest, type McpResponse, resultMessage } from "./mcpMessages.js";

/** The lists a server offers: the field of the result, the capability, and how a change is told. */
export const MCP_LISTS = {
  "tools/list": {
    field: "tools",
    capability: "tools",
    changed: "notifications/tools/list_changed",
  },
  "prompts/list": {
    field: "prompts",
    capability: "prompts",
    changed: "notifications/prompts/list_changed",
  },
  "resources/list": {
    field: "resources",
    capability: "resources",
    changed: "notifications/resources/list_changed",
  },
  "resources/templates/list": {
    field: "resourceTemplates",
    capability: "resources",
    changed: "notifications/resources/list_changed",
  },
} as const;

export type McpListMethod = keyof typeof MCP_LISTS;

export const MCP_LIST_METHODS = Object.keys(MCP_LISTS) as McpListMethod[];

/** What a server says about itself, kept so that a session can open without starting it. */
export interface McpServerCopy {
  /** Its result for `initialize`. */
  init: Record<string, unknown>;
  lists: Partial<Record<McpListMethod, unknown[]>>;
  /** Where it was started; null for a shared server. Its resources may be that folder's files. */
  folder: string | null;
}

export function hasCapability(init: Record<string, unknown>, name: string): boolean {
  return isRecord(init.capabilities) && isRecord(init.capabilities[name]);
}

/**
 * Claude Code's own extensions (channels) are messages a server sends by itself, so a server with
 * one has to run from the start.
 */
export function speaksUnasked(init: Record<string, unknown>): boolean {
  const { capabilities } = init;
  const experimental = isRecord(capabilities) ? capabilities.experimental : undefined;
  return isRecord(experimental) && Object.keys(experimental).some((key) => /^claude\//.test(key));
}

/** Whether two starts of a server showed the same, wherever they were. */
export function isSameOffer(one: McpServerCopy, other: McpServerCopy): boolean {
  return JSON.stringify([one.init, one.lists]) === JSON.stringify([other.init, other.lists]);
}

/**
 * The answer to a request that needs no running server, or null. `folder` is where this session's
 * server would run: resources read in another folder are not an answer.
 */
export function answerFromCopy(
  request: McpRequest,
  copy: McpServerCopy,
  folder: string | null,
): McpResponse | null {
  if (request.method === "ping") return resultMessage(request.id, {});
  if (request.method === "initialize") {
    return resultMessage(request.id, initializeResult(copy.init, request.params?.protocolVersion));
  }
  const list = MCP_LISTS[request.method as McpListMethod];
  const saved = list === undefined ? undefined : copy.lists[request.method as McpListMethod];
  if (list === undefined || saved === undefined) return null;
  const isElsewhere = list.capability === "resources" && copy.folder !== folder;
  return isElsewhere && saved.length > 0
    ? null
    : resultMessage(request.id, { [list.field]: saved });
}

/** Uriel tells the client when a list turns out to have changed, also for a server that never does. */
function initializeResult(init: Record<string, unknown>, wanted: unknown): Record<string, unknown> {
  const capabilities = { ...(isRecord(init.capabilities) ? init.capabilities : {}) };
  for (const { capability } of Object.values(MCP_LISTS)) {
    const offered = capabilities[capability];
    if (isRecord(offered)) capabilities[capability] = { ...offered, listChanged: true };
  }
  // Versions are dates: a client older than the copy gets its own.
  const { protocolVersion } = init;
  const isOlder =
    typeof wanted === "string" && typeof protocolVersion === "string" && wanted < protocolVersion;
  return { ...init, capabilities, ...(isOlder ? { protocolVersion: wanted } : {}) };
}
