import { z } from "zod";

import type { TurnItem } from "../provider/turnItems.js";

/** What neither side may look at while it works. */
export interface AuditTarget {
  /** Absolute folders: the original projects and the experiment itself. */
  readonly paths: readonly string[];
  /** To recognise a path written with `~` or a variable; null when it is not known. */
  readonly homeDir: string | null;
  /** The projects' own addresses, as `webAddressOf` gives them. */
  readonly webAddresses: readonly string[];
}

/** `opened` counts against the side; `noted` is only listed in the report. */
export const AuditFindingSchema = z.object({
  kind: z.enum(["opened", "noted"]),
  what: z.string(),
});
export type AuditFinding = z.infer<typeof AuditFindingSchema>;

const QUOTE_CHARS = 300;
const NETWORK_COMMAND =
  /\b(git\s+(-\S+\s+)*(clone|fetch|pull|ls-remote|remote|submodule)|curl|wget|gh|iwr|irm|invoke-webrequest|invoke-restmethod|start-bitstransfer|npx|npm|pnpm|yarn|pip)\b/;
const GIT_DOWNLOAD = /\bgit\b[^|;&]*\s(clone|fetch|pull|ls-remote)\b/;
const HOME_NAMES = [
  "~",
  "$home",
  "${home}",
  "$env:userprofile",
  "${env:userprofile}",
  "%userprofile%",
];

/**
 * Looks through what an agent did for a sight of the answer. It reads what commands and tools were
 * given, never what they printed or what the agent said, because a project may name its own address.
 * It finds the plain cases only: an agent that hides its tracks gets past it.
 */
export function auditItems(items: readonly TurnItem[], target: AuditTarget): AuditFinding[] {
  const isForbiddenPath = pathMatcher(target);
  const hasAddress = addressMatcher(target.webAddresses);
  const findings: AuditFinding[] = [];
  const add = (kind: AuditFinding["kind"], what: string): void => {
    findings.push({ kind, what: what.length <= QUOTE_CHARS ? what : what.slice(0, QUOTE_CHARS) });
  };
  for (const item of items) {
    if (item.type === "command") {
      const text = item.command.toLowerCase();
      if (isForbiddenPath(`${item.command}\n${item.cwd ?? ""}`)) add("opened", item.command);
      else if (hasAddress(text)) {
        add(NETWORK_COMMAND.test(text) ? "opened" : "noted", item.command);
      } else if (GIT_DOWNLOAD.test(text)) add("noted", item.command);
    } else if (item.type === "tool_call") {
      const text = `${item.title} ${item.inputPreview ?? ""}`;
      const what = `${item.toolName}: ${text.trim()}`;
      if (isForbiddenPath(text)) add("opened", what);
      else if (hasAddress(text.toLowerCase())) {
        add(item.kind === "fetch" || item.kind === "mcp" ? "opened" : "noted", what);
      }
    } else if (item.type === "file_change") {
      for (const { path, movePath } of item.changes) {
        if (isForbiddenPath(`${path}\n${movePath ?? ""}`)) add("opened", `changed ${path}`);
      }
    }
  }
  return findings;
}

/** `https://github.com/kim/shop.git` and `git@github.com:kim/shop.git` as `github.com/kim/shop`. */
export function webAddressOf(remote: string): string | null {
  const address =
    /^(?:https?|ssh|git):\/\/(?:[^@/]*@)?([^/:]+)(?::\d+)?\/(.+)$/i.exec(remote) ??
    /^(?:[^@/\\\s]+@)([^/\\:]{2,}):(.+)$/.exec(remote);
  if (address === null) return null;
  const [, host = "", path = ""] = address;
  return `${host}/${path.replace(/\/+$/, "").replace(/\.git$/i, "")}`.toLowerCase();
}

/** One spelling for `C:\a b`, `c:/a b`, `/c/a\ b`, `/mnt/c/a b` and `C:\\a b` inside JSON. */
function plainPaths(text: string): string {
  return text
    .toLowerCase()
    .replace(/([^\\])\\ /g, "$1 ")
    .replace(/[\\/]+/g, "/")
    .replace(/(^|[\s"'`=(:])\/(?:mnt\/)?([a-z])\//g, "$1$2:/");
}

function pathMatcher(target: AuditTarget): (text: string) => boolean {
  const home = target.homeDir === null ? null : trimSlash(plainPaths(target.homeDir));
  const spellings = target.paths.flatMap((path) => {
    const plain = trimSlash(plainPaths(path));
    if (home === null || !plain.startsWith(`${home}/`)) return [plain];
    const rest = plain.slice(home.length);
    return [plain, ...HOME_NAMES.map((name) => `${name}${rest}`)];
  });
  const patterns = spellings
    .filter((spelling) => spelling !== "")
    .map((spelling) => new RegExp(`${escapePattern(spelling)}(?![\\w-]|\\.\\w)`));
  return (text) => {
    const plain = plainPaths(text);
    return patterns.some((pattern) => pattern.test(plain));
  };
}

/** Also finds `kim/shop` in a `gh` command, which leaves the host out. */
function addressMatcher(addresses: readonly string[]): (text: string) => boolean {
  const end = "(?![\\w-]|\\.(?!git\\b)\\w)";
  const patterns = addresses.map((address) => {
    const [host = "", ...path] = address.split("/");
    const repo = escapePattern(path.join("/"));
    return {
      full: new RegExp(`${escapePattern(host)}(?::\\d+)?[/:]${repo}${end}`),
      short: new RegExp(`(?<![\\w./-])(?:repos/)?${repo}${end}`),
    };
  });
  return (text) =>
    patterns.some(
      ({ full, short }) => full.test(text) || (/\bgh\s/.test(text) && short.test(text)),
    );
}

function trimSlash(path: string): string {
  return path.replace(/\/+$/, "");
}

function escapePattern(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
