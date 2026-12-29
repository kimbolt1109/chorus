import { isRecord } from "./mcpMessages.js";
import {
  hasCapability,
  MCP_LIST_METHODS,
  MCP_LISTS,
  type McpListMethod,
  type McpServerCopy,
} from "./mcpServerCopy.js";

/** A server that never stops handing out pages must not keep Uriel reading. */
const MAX_PAGES = 100;

interface ReadServerCopyInput {
  /** The server's result for `initialize`. */
  init: Record<string, unknown>;
  folder: string | null;
  /** What was known; its list stays where the server now fails to give one. */
  before: McpServerCopy | null;
  ask(method: McpListMethod, params: Record<string, unknown>): Promise<unknown>;
}

/** Reads every list a server offers. Null when there is no list of its tools, old or new. */
export async function readServerCopy(input: ReadServerCopyInput): Promise<McpServerCopy | null> {
  const lists: McpServerCopy["lists"] = {};
  for (const method of MCP_LIST_METHODS) {
    if (!hasCapability(input.init, MCP_LISTS[method].capability)) continue;
    try {
      lists[method] = await readList(method, input.ask);
    } catch {
      const known = input.before?.lists[method];
      if (known !== undefined) lists[method] = known;
      else if (method === "tools/list") return null;
      // Many servers offer resources and have no templates: an empty list says the same.
      else lists[method] = [];
    }
  }
  return { init: input.init, lists, folder: input.folder };
}

/** The notifications that tell a client which lists are no longer the ones it was given. */
export function changedLists(before: McpServerCopy, after: McpServerCopy): string[] {
  const changed = MCP_LIST_METHODS.filter(
    (method) =>
      JSON.stringify(before.lists[method] ?? []) !== JSON.stringify(after.lists[method] ?? []),
  );
  return [...new Set(changed.map((method) => MCP_LISTS[method].changed))];
}

async function readList(
  method: McpListMethod,
  ask: ReadServerCopyInput["ask"],
): Promise<unknown[]> {
  const entries: unknown[] = [];
  let cursor: unknown;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const result = await ask(method, cursor === undefined ? {} : { cursor });
    const list = isRecord(result) ? result[MCP_LISTS[method].field] : undefined;
    if (!isRecord(result) || !Array.isArray(list)) throw new Error(`No list for ${method}`);
    entries.push(...(list as unknown[]));
    cursor = result.nextCursor;
    if (typeof cursor !== "string") break;
  }
  return entries;
}
