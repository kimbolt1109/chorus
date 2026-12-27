import { existsSync, statSync } from "node:fs";
import { extname, isAbsolute } from "node:path";
import type { Writable } from "node:stream";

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
 * the launcher was not built, and for everything but the full path of a readable `.exe`, because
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

/**
 * The launcher's own stream, the fourth of its start. It says what is to happen to the processes a
 * program leaves running when it ends by itself. Without a word they stay only after exit code 0.
 */
export class LauncherLink {
  constructor(private readonly stream: Writable) {
    // The launcher ends with the program, at any moment.
    stream.on("error", () => undefined);
  }

  /** The program is being asked to end, so its end is in order, whatever its exit code. */
  leaveTheRest(): void {
    this.send("L");
  }

  /** The program is about to be killed. */
  clearTheRest(): void {
    this.send("C");
  }

  private send(order: "L" | "C"): void {
    if (this.stream.writable) this.stream.write(order);
  }
}

/** False too for a file nobody may look at: Windows starts Store app aliases, but Node gets EACCES. */
function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}
