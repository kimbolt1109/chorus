import { statSync } from "node:fs";
import { win32 } from "node:path";

/*
 * Windows looks in the current folder before PATH, so a bare name would run a file of that name
 * from whatever repository `uriel` was typed in. Everything the terminal starts is named in full.
 */

const PROGRAMS = {
  cmd: "cmd.exe",
  powershell: "WindowsPowerShell\\v1.0\\powershell.exe",
  taskkill: "taskkill.exe",
  rundll32: "rundll32.exe",
} as const;

/** Windows ignores the case of variable names; a copy of the environment does not. */
function readVariable(env: NodeJS.ProcessEnv, name: string): string | undefined {
  return Object.entries(env).find(
    ([key, value]) => key.toUpperCase() === name && value !== undefined && value !== "",
  )?.[1];
}

/** Full path of a program that ships with Windows. */
export function systemProgram(name: keyof typeof PROGRAMS, env: NodeJS.ProcessEnv): string {
  return win32.join(readVariable(env, "SYSTEMROOT") ?? "C:\\Windows", "System32", PROGRAMS[name]);
}

/**
 * Whether a program is there. An app from the Microsoft Store is started through an alias file:
 * Windows runs it, but refuses to say what it points to, so `existsSync` calls it missing.
 */
export function isInstalled(path: string, stat: (path: string) => unknown = statSync): boolean {
  try {
    stat(path);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EACCES";
  }
}

export interface FindProgramDeps {
  readonly platform?: NodeJS.Platform;
  readonly exists?: (path: string) => boolean;
}

/**
 * Full path of a program on PATH, or null. PATH entries that mean the current folder are skipped. A
 * name that already holds a folder is returned as it is, and so is every name outside Windows,
 * where the current folder is not searched.
 */
export function findProgram(
  command: string,
  env: NodeJS.ProcessEnv,
  deps: FindProgramDeps = {},
): string | null {
  const exists = deps.exists ?? isInstalled;
  if ((deps.platform ?? process.platform) !== "win32" || /[\\/]/.test(command)) return command;
  const endings = (readVariable(env, "PATHEXT") ?? ".COM;.EXE;.BAT;.CMD").toLowerCase().split(";");
  const names = endings.some((ending) => ending !== "" && command.toLowerCase().endsWith(ending))
    ? [command]
    : endings.map((ending) => `${command}${ending}`);
  for (const entry of (readVariable(env, "PATH") ?? "").split(";")) {
    const folder = entry.trim().replace(/^"(.*)"$/, "$1");
    if (!win32.isAbsolute(folder)) continue;
    const found = names.map((name) => win32.join(folder, name)).find((path) => exists(path));
    if (found !== undefined) return found;
  }
  return null;
}

export interface ConsoleProgram {
  readonly file: string;
  readonly shell: string | false;
  /** The environment to start it with. */
  readonly env: NodeJS.ProcessEnv;
}

/**
 * How to start a program that takes over the console. On Windows it may be a .cmd file, which only
 * cmd.exe can run and which may start another program by its bare name, as npm's do with `node`. The
 * variable makes cmd.exe leave the current folder out when it looks for that one. The program
 * inherits it, so it is not set for a plain .exe. Throws when the program is not installed.
 */
export function consoleProgram(
  command: string,
  env: NodeJS.ProcessEnv,
  deps: FindProgramDeps = {},
): ConsoleProgram {
  const program = findProgram(command, env, deps);
  if (program === null) throw new Error(`${command} was not found on PATH.`);
  if ((deps.platform ?? process.platform) !== "win32") return { file: program, shell: false, env };
  return {
    file: `"${program}"`,
    shell: systemProgram("cmd", env),
    env: /\.(exe|com)$/i.test(program) ? env : { ...env, NoDefaultCurrentDirectoryInExePath: "1" },
  };
}
