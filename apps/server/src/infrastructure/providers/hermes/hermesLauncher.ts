import { existsSync, statSync } from "node:fs";
import { extname, isAbsolute, join } from "node:path";

import type { ProviderProfile } from "@chorus/core";
import { z } from "zod";

import type { SpawnCliOptions } from "@/infrastructure/process/cliProcess.js";
import { findOnPath } from "@/infrastructure/process/findExecutable.js";
import { runCli } from "@/infrastructure/providers/acp/cliCommand.js";
import type { AdapterDeps } from "@/infrastructure/providers/adapterDeps.js";

/** A program to start, and the arguments that come before Hermes's own. */
export interface HermesProgram {
  command: string;
  args: string[];
}

const LAUNCHERS = [".cmd", ".bat"];
const RUNTIME_COMMAND = z.array(z.string()).min(1);

/** Where Hermes is: the path set in the profile, a program on PATH, or else its launcher script. */
export function findHermes(
  profile: ProviderProfile,
  deps: Pick<AdapterDeps, "env">,
): string | null {
  if (profile.binaryPath !== null) return profile.binaryPath === "" ? null : profile.binaryPath;
  const found = findOnPath(["hermes"], { env: deps.env, allowScripts: true });
  return found?.toLowerCase().endsWith(".ps1") === true ? null : found;
}

/**
 * The program behind a found Hermes. On Windows Hermes installs a .cmd file, which only cmd.exe can
 * run, and cmd.exe would act on what a message contains. So the launcher is asked once which
 * program it starts, and that program then gets the messages directly.
 */
export class HermesPrograms {
  private known: { key: string; program: HermesProgram } | null = null;

  constructor(
    private readonly deps: AdapterDeps,
    private readonly timeoutMs: number,
  ) {}

  async resolve(path: string): Promise<HermesProgram | null> {
    if (!LAUNCHERS.includes(extname(path).toLowerCase())) return { command: path, args: [] };
    // Inside quotes cmd.exe still replaces %NAME%, so such a path would lead somewhere else.
    if (/[%"]/.test(path) || !existsSync(path)) return null;
    const key = `${path}|${statSync(path).mtimeMs}`;
    if (this.known?.key === key) return this.known.program;

    const { lines, exit } = await runCli(this.deps, this.question(path), this.timeoutMs);
    const program = exit?.code === 0 ? parseRuntimeCommand(lines) : null;
    if (program !== null) this.known = { key, program };
    return program;
  }

  private question(path: string): SpawnCliOptions {
    const { env, dataDir } = this.deps;
    const root = Object.entries(env).find(([name]) => name.toLowerCase() === "systemroot")?.[1];
    return {
      command: root === undefined ? "cmd.exe" : join(root, "System32", "cmd.exe"),
      args: ["/d", "/v:off", "/s", "/c", `""${path}" --print-runtime-command"`],
      windowsVerbatimArguments: true,
      cwd: dataDir === "" ? "." : dataDir,
      env,
    };
  }
}

/** The command in the last line a launcher printed, when it is a program that can be started. */
export function parseRuntimeCommand(lines: readonly string[]): HermesProgram | null {
  let printed: unknown;
  try {
    printed = JSON.parse(lines.findLast((line) => line.trim() !== "") ?? "");
  } catch {
    return null;
  }
  const { data } = RUNTIME_COMMAND.safeParse(printed);
  const [command = "", ...args] = data ?? [];
  const canStart =
    isAbsolute(command) &&
    !LAUNCHERS.includes(extname(command).toLowerCase()) &&
    existsSync(command);
  return canStart ? { command, args } : null;
}
