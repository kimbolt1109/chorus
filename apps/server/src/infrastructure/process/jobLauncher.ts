import { existsSync, statSync } from "node:fs";
import { extname, isAbsolute } from "node:path";

/** The parts of a start that the launcher needs to repeat it. */
export interface ProgramStart {
  command: string;
  args: string[];
  windowsVerbatimArguments?: boolean;
}

/** A start of the launcher, in the terms of child_process.spawn. */
export interface LauncherStart {
  file: string;
  args: string[];
  argv0: string;
}

/** Exit codes in this range say the launcher could not start the program; see win32.rs. */
const START_FAILED = 0xe55a0000;
const START_FAILED_LAST = START_FAILED + 0xffff;

const ERROR_NAMES = new Map([
  [2, "ENOENT"],
  [3, "ENOENT"],
  [5, "EPERM"],
  [193, "EFTYPE"],
  [740, "EACCES"],
]);

/**
 * How to start a program through native/uriel-launcher, which clears everything the program
 * started when the program or this server dies. Null means: start it directly. That is so when
 * the launcher was not built, and for everything but the full path of an existing `.exe`, because
 * only a direct start gives Node's own error for a missing file or a script.
 */
export function launcherStart(
  start: ProgramStart,
  launcherPath: string | null,
  platform: NodeJS.Platform = process.platform,
): LauncherStart | null {
  if (platform !== "win32" || launcherPath === null) return null;
  if (!isAbsolute(start.command) || extname(start.command).toLowerCase() !== ".exe") return null;
  if (!isFile(start.command) || !existsSync(launcherPath)) return null;
  // Node puts quotes around an argument with blanks, unless the caller has done its own quoting.
  const program = start.windowsVerbatimArguments === true ? `"${start.command}"` : start.command;
  return {
    file: launcherPath,
    args: [program, start.command, ...start.args],
    argv0: "uriel-launcher",
  };
}

/** Why the launcher could not start the program, or null when `code` is the program's own. */
export function launcherStartError(code: number | null): string | null {
  if (code === null || code < START_FAILED || code > START_FAILED_LAST) return null;
  const error = code - START_FAILED;
  return ERROR_NAMES.get(error) ?? `Windows error ${error}`;
}

function isFile(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
}
