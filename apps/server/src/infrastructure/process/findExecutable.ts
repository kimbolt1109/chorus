import { statSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";

type Environment = Record<string, string | undefined>;

const NATIVE_EXTENSION = ".exe";
const SCRIPT_EXTENSIONS = [".cmd", ".bat", ".ps1"];

export interface FindOnPathOptions {
  env: Environment;
  allowScripts?: boolean;
  platform?: NodeJS.Platform;
}

/**
 * First existing absolute path for any of `names` on PATH. Candidates are tried in the order
 * name, then extension (native `.exe` before scripts), scanning every PATH directory for each.
 * On win32 a bare name is never returned because CreateProcess cannot run extensionless shims.
 */
export function findOnPath(names: string[], options: FindOnPathOptions): string | null {
  const platform = options.platform ?? process.platform;
  const directories = pathDirectories(options.env, platform);
  for (const candidate of candidateFileNames(names, platform, options.allowScripts === true)) {
    for (const directory of directories) {
      const fullPath = join(directory, candidate);
      if (isFile(fullPath)) return fullPath;
    }
  }
  return null;
}

/** The global npm package directory on Windows (`%APPDATA%\npm\node_modules`), when it exists. */
export function npmGlobalRoot(
  env: Environment,
  platform: NodeJS.Platform = process.platform,
): string | null {
  if (platform !== "win32") return null;
  const appData = readEnv(env, "APPDATA", platform);
  if (appData === undefined || appData === "") return null;
  const root = join(appData, "npm", "node_modules");
  return isDirectory(root) ? root : null;
}

function candidateFileNames(
  names: string[],
  platform: NodeJS.Platform,
  allowScripts: boolean,
): string[] {
  if (platform !== "win32") return names;
  const extensions = allowScripts ? [NATIVE_EXTENSION, ...SCRIPT_EXTENSIONS] : [NATIVE_EXTENSION];
  const candidates: string[] = [];
  for (const name of names) {
    const lower = name.toLowerCase();
    if (extensions.some((extension) => lower.endsWith(extension))) candidates.push(name);
    for (const extension of extensions) candidates.push(`${name}${extension}`);
  }
  return candidates;
}

function pathDirectories(env: Environment, platform: NodeJS.Platform): string[] {
  const raw = readEnv(env, "PATH", platform) ?? "";
  return raw
    .split(delimiter)
    .map((entry) => entry.trim().replace(/^"(.*)"$/, "$1"))
    .filter((entry) => entry !== "" && isAbsolute(entry));
}

/** One variable by name; Windows variable names ignore case. */
export function readEnv(
  env: Environment,
  key: string,
  platform: NodeJS.Platform,
): string | undefined {
  if (platform !== "win32") return env[key];
  const wanted = key.toLowerCase();
  for (const [name, value] of Object.entries(env)) {
    if (name.toLowerCase() === wanted && value !== undefined) return value;
  }
  return undefined;
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}
