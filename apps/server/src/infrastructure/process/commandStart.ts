import { statSync } from "node:fs";
import { delimiter, extname, isAbsolute, join, normalize } from "node:path";

import { ConflictError } from "@chorus/core";

import { readEnv } from "./findExecutable.js";
import { windowsProgram } from "./windowsPrograms.js";

type Environment = Record<string, string | undefined>;

export interface CommandStart {
  command: string;
  args: string[];
  windowsVerbatimArguments?: boolean;
}

const DEFAULT_EXTENSIONS = ".COM;.EXE;.BAT;.CMD";
const PROGRAMS = [".exe", ".com"];
const BATCH_FILES = [".cmd", ".bat"];

/**
 * How to start a command the way Claude Code starts the command of an MCP server: on Windows the
 * folders of PATH one after the other, each with every extension of PATHEXT, and a batch file
 * through cmd.exe. The working folder is never searched. Throws when there is no such program.
 */
export function commandStart(
  command: string,
  args: readonly string[],
  env: Environment,
  platform: NodeJS.Platform = process.platform,
): CommandStart {
  if (platform !== "win32") return { command, args: [...args] };
  const file = findCommand(command, env);
  const extension = file === null ? "" : extname(file).toLowerCase();
  if (file !== null && PROGRAMS.includes(extension)) return { command: file, args: [...args] };
  if (file === null || !BATCH_FILES.includes(extension)) {
    throw new ConflictError(`The program "${command}" was not found.`);
  }
  // The batch files npm writes hand their arguments to a second command line.
  const twice = /node_modules[\\/]\.bin[\\/][^\\/]+\.cmd$/i.test(file);
  const line = [escaped(normalize(file)), ...args.map((arg) => quoted(arg, twice))].join(" ");
  return {
    command: windowsProgram("cmd"),
    args: ["/d", "/s", "/c", `"${line}"`],
    windowsVerbatimArguments: true,
  };
}

function findCommand(command: string, env: Environment): string | null {
  const extensions = (readEnv(env, "PATHEXT", "win32") || DEFAULT_EXTENSIONS).split(";");
  const names = command.includes(".")
    ? [command, ...extensions.map((extension) => command + extension)]
    : extensions.map((extension) => command + extension);
  if (/[\\/]/.test(command)) {
    return isAbsolute(command) ? (names.find(isFile) ?? null) : null;
  }
  const path = readEnv(env, "PATH", "win32") ?? "";
  const folders = path
    .split(delimiter)
    .map((entry) => entry.trim().replace(/^"(.*)"$/, "$1"))
    .filter(isAbsolute);
  for (const folder of folders) {
    const found = names.map((name) => join(folder, name)).find(isFile);
    if (found !== undefined) return found;
  }
  return null;
}

/** Signs that cmd.exe acts on, also between quotes. */
const COMMAND_SIGNS = /([()\][%!^"`<>&|;, *?])/g;

function escaped(text: string): string {
  return text.replace(COMMAND_SIGNS, "^$1");
}

function quoted(arg: string, twice: boolean): string {
  // Backslashes count only before a quote, and there they are written twice.
  const inner = arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, "$1$1");
  const once = escaped(`"${inner}"`);
  return twice ? escaped(once) : once;
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}
