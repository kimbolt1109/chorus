import type { TurnItem } from "@chorus/core";

import { relativeToFolder } from "./relativePath.js";

type ToolKind = Extract<TurnItem, { type: "tool_call" }>["kind"];

const TITLE_MAX = 200;
const ARGUMENT_MAX = 80;
/** An `author` is no secret, and an issue key is what a reader wants to see. */
const SECRET_NAME =
  /token|secret|passw|passphrase|(?:^|[_-])pass$|pwd|credential|creds|auth(?!or(?!iz))|bearer|cookie|(?:api|private|access)[_-]?key|(?<!issue[_-]?|project[_-]?)key$/i;
/** Keys of common services, signed tokens, and an address with a password in it. */
const SECRET_VALUE =
  /^(?:[Bb]earer \S+$|sk[-_]\w{3}|gh[oprsu]_|github_pat_|glpat-|xox[a-z]-|AIza|AKIA|eyJ)|:\/\/[^/\s@]*:[^/\s@]*@/;

/** What a tool call is about: the file and lines, the pattern and folder, the address or query. */
export function targetTitle(kind: ToolKind, input: unknown, cwd?: string): string | undefined {
  if (!isRecord(input)) return undefined;
  switch (kind) {
    case "read":
      return shortLine(readTarget(input, cwd));
    case "search":
      return shortLine(searchTarget(input, cwd));
    case "fetch":
      return shortLine(text(input.url));
    case "web_search":
      return shortLine(text(input.query));
    default:
      return undefined;
  }
}

/** Names an MCP call by its tool and the first argument that fits on the line. */
export function mcpTitle(tool: string, input: unknown): string {
  const argument = isRecord(input) ? firstShortArgument(input, tool) : undefined;
  return argument === undefined ? tool : `${tool}: ${argument}`;
}

/** One line of text, cut where a title ends. */
export function shortLine(value: string | undefined): string | undefined {
  const line = value
    ?.slice(0, TITLE_MAX * 4)
    .replace(/\s+/g, " ")
    .trim();
  if (line === undefined || line === "") return undefined;
  return line.length > TITLE_MAX ? `${line.slice(0, TITLE_MAX - 1)}…` : line;
}

function readTarget(input: Record<string, unknown>, cwd: string | undefined): string | undefined {
  const path = text(input.path) ?? text(input.file_path) ?? text(input.filePath);
  if (path === undefined) return undefined;
  const name = relativeToFolder(path, cwd) || path;
  const pages = text(input.pages);
  if (pages !== undefined) return `${name} pages ${pages}`;
  const from = lineNumber(input.offset);
  const count = lineNumber(input.limit);
  if (count !== undefined) return `${name} lines ${from ?? 1}-${(from ?? 1) + count - 1}`;
  return from === undefined ? name : `${name} from line ${from}`;
}

function searchTarget(input: Record<string, unknown>, cwd: string | undefined): string | undefined {
  const pattern = text(input.pattern) ?? text(input.query);
  if (pattern === undefined) return undefined;
  const path = text(input.path);
  const place = (path && relativeToFolder(path, cwd)) || text(input.glob) || text(input.include);
  return place ? `${pattern} in ${place}` : pattern;
}

function firstShortArgument(input: Record<string, unknown>, tool: string): string | undefined {
  for (const [name, value] of Object.entries(input)) {
    if (SECRET_NAME.test(name)) continue;
    if (typeof value === "number") return String(value);
    if (typeof value === "string") {
      const isShort = value.length <= ARGUMENT_MAX && !value.includes("\n") && value.trim() !== "";
      if (isShort && !SECRET_VALUE.test(value) && !tool.includes(value)) return value;
    }
    const inner = isRecord(value) ? firstShortArgument(value, tool) : undefined;
    if (inner !== undefined) return inner;
  }
  return undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

function lineNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
