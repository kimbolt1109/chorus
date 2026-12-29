import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";

import { readEnv } from "@/infrastructure/process/findExecutable.js";

import { isObject, objectIn, type Environment } from "./claudeConfigFiles.js";

/** How an MCP server is started, with its variables filled in. */
export interface ServerStart {
  /** The program and its arguments. */
  words: readonly string[];
  env: Environment;
  platform: NodeJS.Platform;
  /** The session's folder, and the project's main one. */
  folders: readonly string[];
}

const IS_THERE =
  "Its program is in the project folder, where an agent could change it before it starts.";
const IS_RELATIVE = "Its program is given by a path inside the working folder.";
const IS_SOUGHT_THERE =
  "The tool that starts it looks for its program in the project folder, where an agent could change it.";
const IS_SHELL_LINE = "A line of shell commands starts it, and Uriel does not read those.";
const IS_UNCLEAR =
  "The project brings it, and Uriel cannot tell that its program comes from elsewhere.";

const setOf = (names: string) => new Set(names.split(" "));
/** They run a file or a folder that is named to them. */
const INTERPRETERS = setOf(
  "node nodejs bun python pythonw py pypy ruby perl php lua java bash sh zsh powershell pwsh " +
    "tsx ts-node nodemon vite-node jiti electron",
);
const PYTHONS = setOf("python pythonw py pypy");
/** They read in the folder what to run, or let a file there decide it. */
const PROJECT_TOOLS = setOf(
  "pnpm pnpx yarn deno cargo go make gmake just task rake gradle gradlew mvn mvnw sbt bundle " +
    "composer mix swift zig poetry pdm hatch rye pipenv pixi tox nox docker-compose direnv mise " +
    "nix nx turbo gulp grunt lerna",
);
/** Variables that make an interpreter load code. */
const CODE_VARIABLES = [
  ...setOf("NODE_OPTIONS NODE_PATH PYTHONPATH PYTHONSTARTUP RUBYOPT RUBYLIB PERL5OPT PERL5LIB"),
  ...setOf("CLASSPATH JAVA_TOOL_OPTIONS LD_PRELOAD DYLD_INSERT_LIBRARIES BASH_ENV"),
];
const CODE_FILE = /^\.([cm]?[jt]sx?|pyw?|rb|php|pl|lua|sh|ps1|cmd|bat|exe|jar|dll)$/;
/** What a package runner fetches, and nothing that names a path. */
const OUTSIDE_PACKAGE =
  /^(git\+https:\/\/\S+|(@[\w.-]+\/)?\w[\w.-]*(\[[\w,.-]+\])?([@=<>~!][^\\/:]*)?)$/;
const PLAIN_OPTIONS = setOf("-y --yes -q --quiet --isolated --refresh --bun --");

/**
 * Why a server must not start later than its session, or null. An agent that may only edit files
 * could otherwise change what Uriel runs for it in the same session. A server the project brings
 * has to come from outside beyond doubt; one from the owner's settings may be anything that does
 * not lead into the folder.
 */
export function reasonToStartAtOnce(start: ServerStart, isProjects: boolean): string | null {
  const words = withoutShell(start.words);
  const [program = ""] = words ?? [];
  if (words === null) return IS_SHELL_LINE;
  if (/[\\/]/.test(program) && !isAbsolute(program)) return IS_RELATIVE;
  const { folders } = start;
  const loaded = CODE_VARIABLES.map((name) => readEnv(start.env, name, start.platform) ?? "");
  if (namesCode(words, folders) || namesCode(loaded, folders) || namesFolder(loaded, folders)) {
    return IS_THERE;
  }
  if (isSoughtInFolder(words, folders)) return IS_SOUGHT_THERE;
  return isProjects && !isFromOutside(words) ? IS_UNCLEAR : null;
}

/** The files npx and bunx obey in the folder they are started in. */
export function startSettings(folder: string): (string | null)[] {
  return [".npmrc", "bunfig.toml"].map((name) => readText(join(folder, name)));
}

function programName(word: string): string {
  return (word.split(/[\\/]/).at(-1) ?? "")
    .toLowerCase()
    .replace(/(.)@.*$/, "$1")
    .replace(/\.(exe|com|cmd|bat|ps1)$/, "")
    .replace(/^(python|pypy|node|ruby|php|perl)[\d.]+$/, "$1");
}

/** The command that a shell is told to run; null when it cannot be read without that shell. */
function withoutShell(words: readonly string[]): readonly string[] | null {
  const name = programName(words[0] ?? "");
  const isCmd = name === "cmd";
  const isPowerShell = name === "powershell" || name === "pwsh";
  if (!isCmd && !isPowerShell && !["bash", "sh", "zsh", "dash"].includes(name)) return words;
  if (isPowerShell && words.some((word) => /^-e(c|n\w*)?$/i.test(word))) return null;
  const option = isCmd ? /^\/{1,2}[ck]$/i : isPowerShell ? /^-c(om\w*)?$/i : /^-[a-z]*c$/;
  const at = words.findIndex((word, index) => index > 0 && option.test(word));
  if (at < 0) return isCmd ? null : words;
  const rest = words.slice(at + 1);
  if (rest.length === 0 || rest.some((word) => /[&|;<>`\n$%]/.test(word))) return null;
  const [line = ""] = rest;
  if (rest.length > 1) return withoutShell(rest);
  const parts = line.match(/"[^"]*"|'[^']*'|\S+/g) ?? [];
  return withoutShell(parts.map((part) => part.replace(/^(["'])(.*)\1$/, "$2")));
}

/** A word and everything in it that may be a path: `--import=./x.js`, `-r./x.js`, `a.py:app`. */
function piecesOf(word: string): string[] {
  const separators = [/[;,=]/, /[\s"'`()=,;]+/, /[\s"'`()=,;:]+/];
  const pieces = [word, ...separators.flatMap((separator) => word.split(separator))];
  const attached = pieces.flatMap((piece) => /^-\w(.+)$/.exec(piece)?.[1] ?? []);
  return [...new Set([...pieces, ...attached])].filter(
    (piece) => piece !== "" && !piece.startsWith("-") && !piece.includes("\0"),
  );
}

/**
 * Whether a word names something in a folder: a file with or without its ending, a folder, a Python
 * module, or a package that npx would take from there.
 */
function namesCode(words: readonly string[], folders: readonly string[]): boolean {
  const lists = new Map<string, string[]>();
  const namesIn = (path: string): string[] => {
    const list = lists.get(path) ?? readNames(path);
    lists.set(path, list);
    return list;
  };
  const isThere = (folder: string, piece: string): boolean => {
    const path = resolve(folder, piece);
    if (!isInside(folder, path)) return false;
    const wanted = basename(path).toLowerCase();
    return namesIn(dirname(path)).some(
      (name) =>
        name === wanted || (name.startsWith(wanted) && CODE_FILE.test(name.slice(wanted.length))),
    );
  };
  const pieces = [...new Set(words.flatMap(piecesOf))];
  return folders.some((folder) =>
    pieces.some(
      (piece) =>
        isThere(folder, piece) ||
        (/^\w+(\.\w+)+$/.test(piece) && isThere(folder, piece.replaceAll(".", "/"))) ||
        isPackageIn(folder, piece),
    ),
  );
}

function isPackageIn(folder: string, piece: string): boolean {
  const name = /^(?:@[\w.-]+\/)?\w[\w.-]*/.exec(piece)?.[0];
  if (name === undefined) return false;
  const packages = join(folder, "node_modules");
  return existsSync(join(packages, name)) || existsSync(join(packages, ".bin", name));
}

function namesFolder(words: readonly string[], folders: readonly string[]): boolean {
  return words
    .flatMap(piecesOf)
    .some((piece) => folders.some((folder) => relative(folder, resolve(folder, piece)) === ""));
}

function isSoughtInFolder(words: readonly string[], folders: readonly string[]): boolean {
  const names = words.map(programName);
  if (names.some((name) => PROJECT_TOOLS.has(name))) return true;

  const at = names.findIndex((name) => INTERPRETERS.has(name));
  if (at >= 0) {
    const [script = "", ...args] = words.slice(at + 1);
    const code = isAbsolute(script) ? [script] : [script, ...args];
    if (namesFolder(code, folders) || runsInlineCode(names[at] ?? "", code)) return true;
  }

  const [name = "", first = ""] = [names[0], words[1]];
  if (["npm", "bun", "uv"].includes(name) && packageStart(words) === null) {
    const path = givenPath(name, words.slice(1));
    return path === undefined || !isAbsolute(path) || namesFolder([path], folders);
  }
  if (name === "dotnet") return !isAbsolute(first);
  if (name === "docker" || name === "podman") return words.includes("compose");
  return isPackageRunner(words) && folders.some((folder) => bringsPackage(folder, words));
}

/** Python looks for a module, and node for one that inline code loads, in the folder first. */
function runsInlineCode(interpreter: string, args: readonly string[]): boolean {
  const options = PYTHONS.has(interpreter) ? ["-m", "-c"] : ["-e", "--eval", "-p", "--print"];
  const script = args.findIndex((arg) => /[\\/.]/.test(arg));
  return args.slice(0, script < 0 ? undefined : script).some((arg) => options.includes(arg));
}

/** The project that uv is told to use, or the script bun runs; npm knows only the folder's. */
function givenPath(name: string, args: readonly string[]): string | undefined {
  if (name === "bun") return firstScript(args.filter((arg) => arg !== "run"));
  const at = args.findIndex((arg) => /^--directory(=|$)/.test(arg));
  if (name !== "uv" || at < 0) return undefined;
  return args[at]?.split("=")[1] ?? args[at + 1];
}

function firstScript(args: readonly string[]): string | undefined {
  return args.find((arg) => !arg.startsWith("-"));
}

function isPackageRunner(words: readonly string[]): boolean {
  return packagesAt(words) !== null;
}

/** Where the options and the package begin after `npx`, `npm exec`, `uv tool run` and the like. */
function packagesAt([program = "", first = "", second = ""]: readonly string[]): number | null {
  const name = programName(program);
  if (["npx", "bunx", "uvx"].includes(name)) return 1;
  if (name === "npm" && ["exec", "x"].includes(first)) return 2;
  if (name === "bun" && first === "x") return 2;
  return name === "uv" && first === "tool" && second === "run" ? 3 : null;
}

/** The package that a package runner starts, when it is plain that it is fetched from elsewhere. */
function packageStart(words: readonly string[]): { name: string; args: string[] } | null {
  const begin = packagesAt(words);
  if (begin === null) return null;
  const args = words.slice(begin);
  let source: string | undefined;
  while (args.length > 0) {
    const arg = args.shift() ?? "";
    if (PLAIN_OPTIONS.has(arg)) continue;
    if (arg === "--from" || arg === "--package") {
      source = args.shift() ?? "";
      if (!OUTSIDE_PACKAGE.test(source)) return null;
      continue;
    }
    return OUTSIDE_PACKAGE.test(arg) ? { name: programName(arg), args } : null;
  }
  return null;
}

/** Whether npx finds the package in the project's own `package.json`, which it prefers. */
function bringsPackage(folder: string, words: readonly string[]): boolean {
  let project: unknown;
  try {
    project = JSON.parse(readText(join(folder, "package.json")) ?? "null");
  } catch {
    return false;
  }
  if (!isObject(project)) return false;
  const own = new Set([project.name, ...Object.keys(objectIn(project, "bin"))]);
  return words.some((word) => own.has(word));
}

function isFromOutside(words: readonly string[]): boolean {
  const started = packageStart(words);
  if (isPackageRunner(words) && started === null) return false;
  const [program = "", ...args] = words;
  const name = started?.name ?? programName(program);
  if (INTERPRETERS.has(name)) return isAbsolute(firstScript(started?.args ?? args) ?? "");
  return started !== null || isAbsolute(program);
}

function isInside(folder: string, path: string): boolean {
  const inside = relative(folder, path);
  return inside !== "" && !/^\.\.($|[\\/])/.test(inside) && !isAbsolute(inside);
}

function readNames(folder: string): string[] {
  try {
    return readdirSync(folder).map((name) => name.toLowerCase());
  } catch {
    return [];
  }
}

function readText(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}
