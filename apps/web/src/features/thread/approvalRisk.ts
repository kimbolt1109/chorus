import { isUnder, pathFrom, runsOutside, type RuntimeRequest } from "@chorus/core";

import { FOLDER_BEFORE, folderGoneTo, namedFolders } from "./commandFolders";
import {
  isPlainCommand,
  isPlainInCmd,
  isPlainInPowerShell,
  redirectTargets,
  splitCommand,
  type Segment,
} from "./commandLine";
import { isReadOnlyProgram } from "./readOnlyPrograms";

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

/** What a wildcard may stand for: a file can have the name of an option. */
const ANY_FILE_NAME = "--*";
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
const HOME_FOLDER = /^(?:~|\$HOME|\$\{HOME\}|\$env:USERPROFILE|%USERPROFILE%)(?:[\\/]|$)/i;
/** A folder held in a variable. Without a value, what is left of the path starts at the root. */
const VARIABLE_FOLDER = /^(?!\$\{?PWD\b)(?:\$\{?(?:env:)?\w+\}?|%\w+%)[\\/]/i;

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
  runsOutside: "Runs outside this project",
  goesBack: "Goes back to a folder that is not named here",
  leavesSandbox: "Asks to run outside the sandbox",
} as const;

/** Where a command stands: the project, the folder it runs in, and the shell that reads it. */
interface Place {
  root: string | null;
  folder: string;
  shell: Approval["shell"];
}

export function approvalRisk(request: Approval, workspaceRoot: string | null): ApprovalRisk {
  const reasons: string[] = [];
  if (request.leavesSandbox === true) reasons.push(REASON.leavesSandbox);
  if (runsOutside(request, workspaceRoot)) reasons.push(REASON.runsOutside);
  const content = contentRisk(request, workspaceRoot);
  if (reasons.length === 0) return content;
  return { level: "risky", reasons: [...new Set([...reasons, ...content.reasons])] };
}

function contentRisk(request: Approval, workspaceRoot: string | null): ApprovalRisk {
  const place: Place = {
    root: workspaceRoot,
    folder: request.cwd ?? workspaceRoot ?? "",
    shell: request.shell,
  };
  if (request.subject === "file_change") {
    const paths = request.detail
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    return paths.some((path) => isOutside(path, place))
      ? { level: "risky", reasons: [REASON.fileOutside] }
      : { level: "change", reasons: [] };
  }
  if (request.subject !== "command" || request.detail.trim() === "") {
    return { level: "change", reasons: [] };
  }

  const reasons = commandReasons(request.detail, place);
  if (reasons.length > 0) return { level: "risky", reasons };
  return { level: isReadOnlyLine(request, workspaceRoot) ? "read" : "change", reasons: [] };
}

function commandReasons(command: string, start: Place): string[] {
  const segments = splitCommand(command);
  const reasons = new Set<string>();
  const foldersBefore: string[] = [];
  const foldersAround: string[] = [];
  let place = start;
  segments.forEach((segment, index) => {
    for (const bracket of segment.brackets ?? "") {
      const folder = bracket === "(" ? undefined : foldersAround.pop();
      if (bracket === "(") foldersAround.push(place.folder);
      // Except in PowerShell, brackets are a shell of their own, and its `cd` ends with it.
      else if (folder !== undefined && place.shell !== "powershell") place = { ...place, folder };
    }
    const { program, args, at } = commandIn(segment.tokens, place, reasons);
    const writes = redirectTargets(segment.tokens, place.shell);
    if (writes.some((target) => isOutside(target, place))) reasons.add(REASON.writeOutside);
    if (segment.piped && SHELLS.has(program)) {
      const earlier = segments.slice(0, index).map((entry) => programOf(entry.tokens).program);
      if (earlier.some((name) => DOWNLOADERS.has(name))) reasons.add(REASON.downloadRun);
    }
    for (const reason of programReasons(program, args, at)) reasons.add(reason);
    const script = shellScript(program, args);
    if (script !== "") {
      const shell = POSIX_SHELLS.has(program) ? "posix" : "powershell";
      for (const reason of commandReasons(script, { ...at, shell })) reasons.add(reason);
    }
    const next = folderGoneTo(program, args);
    if (next === FOLDER_BEFORE) {
      const folder = foldersBefore.pop();
      if (folder === undefined) reasons.add(REASON.goesBack);
      else place = { ...place, folder };
    } else if (next !== undefined) {
      foldersBefore.push(place.folder);
      place = inFolder(next, place, reasons);
    }
  });
  return [...reasons];
}

/** The program that a command runs, also behind `env`, and the place that its options name. */
function commandIn(
  tokens: string[],
  place: Place,
  reasons: Set<string>,
): { program: string; args: string[]; at: Place } {
  const { program, args } = programOf(tokens);
  const { folders, rest } = namedFolders(program, args);
  const at = folders.reduce((from, folder) => inFolder(folder, from, reasons), place);
  return program === "env" && rest.length > 0
    ? commandIn(rest, at, reasons)
    : { program, args: rest, at };
}

/** The place after going to a folder, which is a reason of its own when it lies outside. */
function inFolder(folder: string, place: Place, reasons: Set<string>): Place {
  if (isOutside(folder, place)) reasons.add(REASON.runsOutside);
  const isHome = HOME_FOLDER.test(folder);
  return { ...place, folder: isHome ? folder : pathFrom(place.folder, folder) };
}

function isReadOnlyLine({ detail, shell }: Approval, root: string | null): boolean {
  const readsOnly = ({ tokens, startsWithGlob }: Segment): boolean => {
    const { program, args, isKnown } = programOf(tokens);
    return (
      isKnown &&
      // A shell without a name can be a POSIX one.
      redirectTargets(tokens, shell ?? "posix").length === 0 &&
      isReadOnlyProgram(program, startsWithGlob ? [...args, ANY_FILE_NAME] : args, root, shell)
    );
  };
  if (!isPlainCommand(detail) || !splitCommand(detail).every(readsOnly)) return false;
  if (shell === "posix") return true;
  if (!isPlainInPowerShell(detail)) return false;
  // Without a word from the provider the line may go to cmd.exe, which reads it in its own way.
  return (
    shell === "powershell" || (isPlainInCmd(detail) && splitCommand(detail, "cmd").every(readsOnly))
  );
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

function programReasons(program: string, args: string[], place: Place): string[] {
  const lower = args.map((arg) => arg.toLowerCase());
  const has = (...words: string[]) => words.some((word) => lower.includes(word));
  const sub = lower.find((arg) => !arg.startsWith("-"));
  switch (program) {
    case "git": {
      if (sub === "push") return [REASON.push];
      if (sub === "reset" && has("--hard")) return [REASON.discard];
      if (sub === "clean" && lower.some((arg) => /^-\w*f/.test(arg) || arg === "--force")) {
        return [REASON.discard];
      }
      if (sub === "branch" && args.includes("-D")) return [REASON.discard];
      if ((sub === "checkout" || sub === "restore") && has(".")) return [REASON.discard];
      if (sub === "stash" && has("drop", "clear")) return [REASON.discard];
      return [];
    }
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
      (target) =>
        target === "/" ||
        target === "*" ||
        target === "/*" ||
        VARIABLE_FOLDER.test(target) ||
        isOutside(target, place),
    );
    if (outside) return [REASON.deleteOutside];
    return targets.some((target) => /(^|[\\/])\.git[\\/]?$/.test(target)) ? [REASON.discard] : [];
  }
  if (WRITERS.has(program)) {
    return args.some((arg) => !arg.startsWith("-") && isOutside(arg, place))
      ? [REASON.writeOutside]
      : [];
  }
  if (MOVERS.has(program)) {
    const destination = args.filter((arg) => !arg.startsWith("-")).at(-1);
    return destination !== undefined && isOutside(destination, place) ? [REASON.writeOutside] : [];
  }
  return [];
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

/**
 * The program by its bare name, and whether that name can be trusted to be the real one. A variable
 * set in front of it, such as PATH or GIT_EXTERNAL_DIFF, can put another program in its place.
 */
function programOf(tokens: string[]): { program: string; args: string[]; isKnown: boolean } {
  const start = tokens.findIndex((token) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(token));
  if (start === -1) return { program: "", args: [], isKnown: false };
  const raw = tokens[start] ?? "";
  const base = raw.split(/[\\/]/).at(-1) ?? raw;
  return {
    program: base.toLowerCase().replace(/\.(exe|cmd|bat|ps1)$/, ""),
    args: tokens.slice(start + 1),
    isKnown: start === 0 && isKnownProgram(raw),
  };
}

/** True for a bare name, which the shell looks up, and for the path of an installed program. */
function isKnownProgram(raw: string): boolean {
  const path = raw.replace(/\\/g, "/");
  if (!path.includes("/")) return true;
  if (path.split("/").includes("..")) return false;
  return POSIX_SYSTEM_PROGRAM.test(raw) || SYSTEM_PROGRAM.test(path);
}

function isOutside(path: string, { root, folder, shell }: Place): boolean {
  if (HOME_FOLDER.test(path)) return true;
  if (root === null) return false;
  // Git Bash calls the drive C: `/c`. A shell without a name can be it.
  const mayBeGitBash = shell !== "powershell" && /^[A-Za-z]:/.test(root);
  const native = mayBeGitBash ? path.replace(/^\/([A-Za-z])(?=\/|$)/, "$1:") : path;
  return !isUnder(pathFrom(folder, native), root);
}
