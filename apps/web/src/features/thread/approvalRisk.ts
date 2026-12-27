import type { RuntimeRequest } from "@chorus/core";

import { relativeToRoot } from "./workspacePaths";

/**
 * How much an approval can hurt, so the card can match its friction to the risk (mixed-initiative
 * tiers) instead of asking the same way for everything (which trains people to click through).
 * "risky" means an effect a turn revert cannot undo: it leaves the machine, discards Git work,
 * needs elevation, or lands outside the workspace. Every reason names what actually matched.
 */
export type ApprovalRiskLevel = "read" | "change" | "risky";

export interface ApprovalRisk {
  level: ApprovalRiskLevel;
  reasons: string[];
}

type Approval = Extract<RuntimeRequest, { kind: "approval" }>;

interface Segment {
  tokens: string[];
  piped: boolean;
}

const READ_ONLY = new Set([
  "ls",
  "dir",
  "pwd",
  "cat",
  "type",
  "head",
  "tail",
  "less",
  "more",
  "wc",
  "grep",
  "rg",
  "ag",
  "tree",
  "which",
  "where",
  "whoami",
  "date",
  "stat",
  "file",
  "du",
  "df",
  "echo",
  "printf",
  "sort",
  "uniq",
  "get-childitem",
  "gci",
  "get-content",
  "gc",
  "select-string",
  "sls",
  "get-location",
  "test-path",
  "get-item",
  "measure-object",
]);
const READ_ONLY_GIT = new Set([
  "status",
  "diff",
  "log",
  "show",
  "rev-parse",
  "ls-files",
  "blame",
  "grep",
  "describe",
  "shortlog",
]);
const DELETERS = new Set(["rm", "rmdir", "rd", "del", "erase", "unlink", "remove-item", "ri"]);
const WRITERS = new Set(["tee", "out-file", "set-content", "add-content"]);
const MOVERS = new Set(["cp", "mv", "copy", "move", "copy-item", "move-item"]);
const DOWNLOADERS = new Set([
  "curl",
  "wget",
  "irm",
  "iwr",
  "invoke-restmethod",
  "invoke-webrequest",
]);
const SHELLS = new Set([
  "sh",
  "bash",
  "zsh",
  "dash",
  "iex",
  "invoke-expression",
  "powershell",
  "pwsh",
  "python",
  "node",
]);
const POSIX_SHELLS = new Set(["sh", "bash", "zsh", "dash"]);
const POWERSHELLS = new Set(["powershell", "pwsh"]);
/**
 * Programs in folders only an administrator can write to. The name of a program anywhere else says
 * nothing: an agent can write its own `ls` into the project.
 */
const SYSTEM_PROGRAM =
  /^c:\/(?:windows\/(?:system32|syswow64|sysnative)\/[^/]+|program files(?: \(x86\))?\/.+)$/i;
const POSIX_SYSTEM_PROGRAM = /^\/(?:usr\/)?s?bin\/[^/\\]+$/;
const NULL_DEVICES = new Set(["/dev/null", "nul", "$null"]);

const REASON = {
  push: "Pushes commits to a remote",
  publish: "Publishes a package or release",
  github: "Changes GitHub",
  downloadRun: "Runs a script downloaded from the internet",
  send: "Sends data over the network",
  remote: "Connects to another machine",
  discard: "Discards Git work",
  system: "Needs administrator rights or changes the system",
  deploy: "Deploys or changes remote infrastructure",
  deleteOutside: "Deletes files outside this project",
  writeOutside: "Writes outside this project",
  fileOutside: "Changes files outside this project",
} as const;

export function approvalRisk(request: Approval, workspaceRoot: string | null): ApprovalRisk {
  if (request.subject === "file_change") {
    const paths = request.detail
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    return paths.some((path) => isOutside(path, workspaceRoot))
      ? { level: "risky", reasons: [REASON.fileOutside] }
      : { level: "change", reasons: [] };
  }
  if (request.subject !== "command" || request.detail.trim() === "") {
    return { level: "change", reasons: [] };
  }

  const segments = splitCommand(request.detail);
  const reasons = new Set<string>();
  // Command substitution can hide anything, so it never counts as read-only.
  let readOnly = !/\$\(|`/.test(request.detail);
  segments.forEach((segment, index) => {
    const { program, args, isKnown } = programOf(segment.tokens);
    const writes = redirectTargets(segment.tokens);
    if (writes.length > 0) readOnly = false;
    if (writes.some((target) => isOutside(target, workspaceRoot))) reasons.add(REASON.writeOutside);
    if (segment.piped && SHELLS.has(program)) {
      const earlier = segments.slice(0, index).map((entry) => programOf(entry.tokens).program);
      if (earlier.some((name) => DOWNLOADERS.has(name))) reasons.add(REASON.downloadRun);
    }
    for (const reason of programReasons(program, args, workspaceRoot)) reasons.add(reason);
    const script = shellScript(program, args);
    if (script !== "") {
      const inner = approvalRisk({ ...request, detail: script }, workspaceRoot);
      for (const reason of inner.reasons) reasons.add(reason);
    }
    if (!isKnown || !isReadOnly(program, args)) readOnly = false;
  });

  if (reasons.size > 0) return { level: "risky", reasons: [...reasons] };
  return { level: readOnly ? "read" : "change", reasons: [] };
}

/** The script handed to a shell on its command line, as in `bash -lc "..."`; empty without one. */
function shellScript(program: string, args: string[]): string {
  if (POSIX_SHELLS.has(program)) {
    const flag = args.findIndex((arg) => /^-[a-z]*c$/.test(arg));
    return flag === -1 ? "" : (args[flag + 1] ?? "");
  }
  if (POWERSHELLS.has(program)) {
    const flag = args.findIndex((arg) => /^-c(ommand)?$/i.test(arg));
    return flag === -1 ? "" : args.slice(flag + 1).join(" ");
  }
  return "";
}

function programReasons(program: string, args: string[], root: string | null): string[] {
  const lower = args.map((arg) => arg.toLowerCase());
  const has = (...words: string[]) => words.some((word) => lower.includes(word));
  const sub = lower.find((arg) => !arg.startsWith("-"));
  switch (program) {
    case "git":
      if (sub === "push") return [REASON.push];
      if (sub === "reset" && has("--hard")) return [REASON.discard];
      if (sub === "clean" && lower.some((arg) => /^-\w*f/.test(arg) || arg === "--force")) {
        return [REASON.discard];
      }
      if (sub === "branch" && args.includes("-D")) return [REASON.discard];
      if ((sub === "checkout" || sub === "restore") && has(".")) return [REASON.discard];
      if (sub === "stash" && has("drop", "clear")) return [REASON.discard];
      return [];
    case "npm":
    case "pnpm":
    case "yarn":
    case "bun":
    case "cargo":
      return sub === "publish" ? [REASON.publish] : [];
    case "twine":
      return sub === "upload" ? [REASON.publish] : [];
    case "gh":
      if (sub === "release" && has("create", "upload", "delete")) return [REASON.publish];
      if ((sub === "pr" && has("create", "merge")) || (sub === "repo" && has("create", "delete"))) {
        return [REASON.github];
      }
      return [];
    case "curl":
      return curlSendsData(args) ? [REASON.send] : [];
    case "wget":
      return lower.some((arg) =>
        /^--(post-data|post-file|method=(post|put|patch|delete))/.test(arg),
      )
        ? [REASON.send]
        : [];
    case "irm":
    case "iwr":
    case "invoke-restmethod":
    case "invoke-webrequest":
      return has("-body", "-infile") || methodSends(lower) ? [REASON.send] : [];
    case "ssh":
    case "scp":
    case "sftp":
      return [REASON.remote];
    case "rsync":
      return args.some((arg) => /^[^\\/]*[^\\/:]:/.test(arg) && !/^[A-Za-z]:[\\/]/.test(arg))
        ? [REASON.remote]
        : [];
    case "sudo":
    case "doas":
    case "su":
    case "runas":
    case "diskpart":
    case "dd":
    case "shutdown":
    case "reboot":
    case "halt":
    case "poweroff":
    case "restart-computer":
    case "stop-computer":
    case "set-executionpolicy":
      return [REASON.system];
    case "reg":
      return sub === "add" || sub === "delete" || sub === "import" ? [REASON.system] : [];
    case "start-process":
      return has("runas") ? [REASON.system] : [];
    case "format":
      return args.some((arg) => /^[A-Za-z]:$/.test(arg)) ? [REASON.system] : [];
    case "terraform":
      return sub === "apply" || sub === "destroy" ? [REASON.deploy] : [];
    case "kubectl":
      return sub === "apply" || sub === "delete" ? [REASON.deploy] : [];
    case "docker":
      return sub === "push" ? [REASON.deploy] : [];
    case "firebase":
    case "fly":
    case "netlify":
      return sub === "deploy" ? [REASON.deploy] : [];
    case "vercel":
      return has("--prod") ? [REASON.deploy] : [];
  }
  if (program.startsWith("mkfs")) return [REASON.system];
  if (DELETERS.has(program)) {
    const targets = args.filter((arg) => !arg.startsWith("-") && !/^\/[a-z]$/i.test(arg));
    const outside = targets.some(
      (target) => target === "/" || target === "*" || target === "/*" || isOutside(target, root),
    );
    if (outside) return [REASON.deleteOutside];
    return targets.some((target) => /(^|[\\/])\.git[\\/]?$/.test(target)) ? [REASON.discard] : [];
  }
  if (WRITERS.has(program)) {
    return args.some((arg) => !arg.startsWith("-") && isOutside(arg, root))
      ? [REASON.writeOutside]
      : [];
  }
  if (MOVERS.has(program)) {
    const destination = args.filter((arg) => !arg.startsWith("-")).at(-1);
    return destination !== undefined && isOutside(destination, root) ? [REASON.writeOutside] : [];
  }
  return [];
}

function isReadOnly(program: string, args: string[]): boolean {
  if (program === "git") {
    const sub = args.find((arg) => !arg.startsWith("-"));
    return sub !== undefined && READ_ONLY_GIT.has(sub.toLowerCase());
  }
  if (program === "find") {
    return !args.some((arg) => /^-(delete|exec|execdir|ok|okdir|fprint)/.test(arg));
  }
  return READ_ONLY.has(program);
}

/** curl short flags are case-sensitive: -F posts a form and -T uploads, -f and -t do not. */
function curlSendsData(args: string[]): boolean {
  return (
    args.some((arg) => ["-d", "-F", "-T", "--form", "--upload-file"].includes(arg)) ||
    args.some((arg) => arg.startsWith("--data")) ||
    methodSends(args.map((arg) => arg.toLowerCase()))
  );
}

function methodSends(lowerArgs: string[]): boolean {
  return lowerArgs.some((arg, index) => {
    const method = /^(-x|--request|-method)$/.test(arg)
      ? lowerArgs[index + 1]
      : /^-x(\w+)$/.exec(arg)?.[1];
    return method !== undefined && /^(post|put|patch|delete)$/.test(method);
  });
}

/** Paths that `>`/`>>` redirections write to, ignoring stream merges and null devices. */
function redirectTargets(tokens: string[]): string[] {
  const targets: string[] = [];
  tokens.forEach((token, index) => {
    const match = /^\d?>>?(.*)$/.exec(token);
    if (match === null) return;
    const target = match[1] !== "" ? match[1] : tokens[index + 1];
    if (target === undefined || target.startsWith("&")) return;
    if (NULL_DEVICES.has(target.toLowerCase())) return;
    targets.push(target);
  });
  return targets;
}

/** The program by its bare name, and whether that name can be trusted to be the real one. */
function programOf(tokens: string[]): { program: string; args: string[]; isKnown: boolean } {
  const start = tokens.findIndex((token) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(token));
  if (start === -1) return { program: "", args: [], isKnown: false };
  const raw = tokens[start] ?? "";
  const base = raw.split(/[\\/]/).at(-1) ?? raw;
  return {
    program: base.toLowerCase().replace(/\.(exe|cmd|bat|ps1)$/, ""),
    args: tokens.slice(start + 1),
    isKnown: isKnownProgram(raw),
  };
}

/** True for a bare name, which the shell looks up, and for the path of an installed program. */
function isKnownProgram(raw: string): boolean {
  const path = raw.replace(/\\/g, "/");
  if (!path.includes("/")) return true;
  if (path.split("/").includes("..")) return false;
  return POSIX_SYSTEM_PROGRAM.test(raw) || SYSTEM_PROGRAM.test(path);
}

/** Splits on `&&`, `||`, `;`, `|` and newlines outside quotes, then into whitespace tokens. */
function splitCommand(command: string): Segment[] {
  const segments: Segment[] = [];
  let current = "";
  let quote: string | null = null;
  let piped = false;
  const flush = (nextPiped: boolean) => {
    const tokens = [...current.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map(
      (match) => match[1] ?? match[2] ?? match[3] ?? "",
    );
    if (tokens.length > 0) segments.push({ tokens, piped });
    current = "";
    piped = nextPiped;
  };
  for (let index = 0; index < command.length; index += 1) {
    const char = command[index] ?? "";
    const next = command[index + 1];
    if (quote !== null) {
      if (char === quote) quote = null;
      current += char;
    } else if (char === '"' || char === "'") {
      quote = char;
      current += char;
    } else if ((char === "&" || char === "|") && next === char) {
      flush(false);
      index += 1;
    } else if (char === "|") {
      flush(true);
    } else if (char === ";" || char === "\n") {
      flush(false);
    } else {
      current += char;
    }
  }
  flush(false);
  return segments;
}

function isOutside(path: string, root: string | null): boolean {
  if (path === "~" || path.startsWith("~/") || path.startsWith("~\\")) return true;
  if (root === null) return false;
  const absolute = /^[A-Za-z]:[\\/]/.test(path) || path.startsWith("/") || path.startsWith("\\\\");
  return absolute && relativeToRoot(path, root) === path;
}
