import { existsSync } from "node:fs";
import { join } from "node:path";

/** Where a per-user install of Orca keeps its command, under %LOCALAPPDATA%. */
const INSTALL_RELATIVE_PATH = join("Programs", "orca", "resources", "bin");

/**
 * Names to look for, best first. `orca.exe` beats `orca.cmd` because cmd.exe re-reads batch
 * arguments and can mangle `& | > < % ^ "` or cut a message at a newline.
 */
const EXECUTABLE_NAMES = ["orca.exe", "orca.cmd", "orca"] as const;

/**
 * Finds the Orca command that lists and messages Orca terminals: `APP_ORCA_CLI_PATH` when set,
 * else the per-user install, else the bare name `orca`, which the shell finds on PATH. It never
 * returns nothing, so a missing Orca shows up as a failed command and not as a crash at startup.
 *
 * The environment is passed in (it comes from the loaded config); this module reads none itself.
 */
export function resolveOrcaCliPath(
  env: NodeJS.ProcessEnv,
  fileExists: (path: string) => boolean = existsSync,
): string {
  const explicit = env["APP_ORCA_CLI_PATH"]?.trim();
  if (explicit !== undefined && explicit !== "") return explicit;

  const localAppData = env["LOCALAPPDATA"]?.trim();
  if (localAppData !== undefined && localAppData !== "") {
    const installDir = join(localAppData, INSTALL_RELATIVE_PATH);
    for (const name of EXECUTABLE_NAMES) {
      const candidate = join(installDir, name);
      if (fileExists(candidate)) return candidate;
    }
  }
  return "orca";
}
