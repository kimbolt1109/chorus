import { access, readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { readEnv } from "@/infrastructure/process/findExecutable.js";

export type Environment = Record<string, string | undefined>;
export type JsonObject = Record<string, unknown>;

/** Everything Claude Code reads to decide which MCP servers a session in `folder` gets. */
export interface ClaudeConfigFiles {
  folder: string;
  configDir: string;
  /** Set when the owner chose another folder than the usual one, for a second account. */
  chosenConfigDir: string | null;
  home: string;
  /** Where settings of a project are kept: the main repository, also for a worktree. */
  projectRoot: string;
  /** The folder as it is called in the main repository, so the same for every worktree. */
  place: string;
  /** `.claude.json`: the owner's servers, and what is kept for each project. */
  global: JsonObject;
  userSettings: JsonObject;
  /** False when one of the two above is there and could not be opened. */
  isComplete: boolean;
  /** False when a settings file, the user's or the project's, is there and could not be opened. */
  areSettingsKnown: boolean;
  /** `.claude/settings.json` and `settings.local.json` of the folder, the stronger one last. */
  projectSettings: JsonObject[];
  /** `settings.local.json` of a worktree's main repository, which counts too except on Windows. */
  mainLocalSettings: JsonObject;
  /** The `.mcp.json` files of the folder and those above it, the nearest first. */
  mcpFiles: JsonObject[];
}

/**
 * Null when the settings are not the owner's alone: an organisation's rules may refuse what Uriel
 * would put in the place of a server.
 */
export async function readClaudeConfigFiles(
  folder: string,
  env: Environment,
  platform: NodeJS.Platform = process.platform,
): Promise<ClaudeConfigFiles | null> {
  const files = await readFilesBesideRules(folder, env, platform);
  return (await isManaged(files.configDir, env, platform)) ? null : files;
}

/** The same files, also where an organisation keeps rules that Uriel cannot read. */
export async function readFilesBesideRules(
  folder: string,
  env: Environment,
  platform: NodeJS.Platform = process.platform,
): Promise<ClaudeConfigFiles> {
  const home = claudeHome(env, platform);
  const chosen = readEnv(env, "CLAUDE_CONFIG_DIR", platform);
  const configDir = chosen || join(home, ".claude");
  const [project, global, userSettings, shared, local, mcpFiles] = await Promise.all([
    findProject(folder),
    readGlobalConfig(configDir, chosen || home),
    openJsonObject(join(configDir, "settings.json")),
    openJsonObject(join(folder, ".claude", "settings.json")),
    openJsonObject(join(folder, ".claude", "settings.local.json")),
    Promise.all(foldersUpFrom(folder).map((above) => readJsonObject(join(above, ".mcp.json")))),
  ]);
  const hasMainLocal = platform !== "win32" && relative(project.projectRoot, folder) !== "";
  const mainLocal = hasMainLocal
    ? await openJsonObject(join(project.projectRoot, ".claude", "settings.local.json"))
    : {};
  return {
    folder,
    configDir,
    chosenConfigDir: chosen || null,
    home,
    ...project,
    global: global ?? {},
    userSettings: userSettings ?? {},
    isComplete: global !== null && userSettings !== null,
    areSettingsKnown: ![userSettings, shared, local, mainLocal].includes(null),
    projectSettings: [shared ?? {}, local ?? {}],
    mainLocalSettings: mainLocal ?? {},
    mcpFiles,
  };
}

/**
 * Uriel gives each chat without a project a new folder inside its data folder. They all count as one
 * place, or no chat would get what another one showed of a server.
 */
export async function withOnePlaceForChats(
  files: ClaudeConfigFiles,
  dataDir: string,
): Promise<ClaudeConfigFiles> {
  const [kind = "", ...deeper] = relative(dataDir, files.folder).split(sep);
  if (deeper.length === 0 || kind === ".." || isAbsolute(kind + sep)) return files;
  const own = foldersUpFrom(files.folder).slice(0, deeper.length);
  const found = await Promise.all(own.map((folder) => exists(join(folder, ".git"))));
  return found.includes(true) ? files : { ...files, place: join(dataDir, kind) };
}

/** The same files without all that belongs to a project: a shared server runs in none. */
export function withoutProject(files: ClaudeConfigFiles): ClaudeConfigFiles {
  return { ...files, global: { ...files.global, projects: {} }, projectSettings: [], mcpFiles: [] };
}

export function claudeHome(env: Environment, platform: NodeJS.Platform): string {
  return readEnv(env, platform === "win32" ? "USERPROFILE" : "HOME", platform) || homedir();
}

/** Older versions kept it in the settings folder, and where that file is left only it counts. */
async function readGlobalConfig(configDir: string, folder: string): Promise<JsonObject | null> {
  const old = join(configDir, ".config.json");
  return openJsonObject((await exists(old)) ? old : join(folder, ".claude.json"));
}

/** An object from a JSON file; empty when there is no such file or it cannot be read. */
async function readJsonObject(path: string): Promise<JsonObject> {
  return (await openJsonObject(path)) ?? {};
}

/**
 * Null when the file is there and cannot be opened. One that is not JSON counts as empty, because
 * Claude Code takes nothing from it either.
 */
export async function openJsonObject(path: string): Promise<JsonObject | null> {
  let bytes: Buffer;
  try {
    bytes = await readFile(path);
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "ENOENT" ? {} : null;
  }
  try {
    const value = parseJsonFile(bytes);
    return isObject(value) ? value : {};
  } catch {
    return {};
  }
}

/** Windows editors and PowerShell add a byte order mark or write UTF-16; Claude Code takes both. */
export function parseJsonFile(bytes: Buffer): unknown {
  const isUtf16 = bytes[0] === 0xff && bytes[1] === 0xfe;
  return JSON.parse(new TextDecoder(isUtf16 ? "utf-16le" : "utf-8").decode(bytes));
}

export function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function objectIn(from: JsonObject, field: string): JsonObject {
  const value = from[field];
  return isObject(value) ? value : {};
}

export function stringsIn(from: JsonObject, field: string): string[] {
  const value = from[field];
  return Array.isArray(value) ? value.filter((entry) => typeof entry === "string") : [];
}

async function isManaged(
  configDir: string,
  env: Environment,
  platform: NodeJS.Platform,
): Promise<boolean> {
  const programFiles = readEnv(env, "ProgramFiles", platform) || "C:\\Program Files";
  const folder =
    platform === "win32"
      ? join(programFiles, "ClaudeCode")
      : platform === "darwin"
        ? "/Library/Application Support/ClaudeCode"
        : "/etc/claude-code";
  const names = await readdir(folder).catch((): string[] => []);
  return (
    names.some((name) => /^managed-/i.test(name)) ||
    (await exists(join(configDir, "remote-settings.json")))
  );
}

function foldersUpFrom(folder: string): string[] {
  const folders = [folder];
  for (let at = folder; dirname(at) !== at; at = dirname(at)) folders.push(dirname(at));
  return folders;
}

/**
 * The folders whose `.claude` has the skills and commands of the project a session works on: from its
 * folder up to the repository, or without one up to the home folder, whose `.claude` is the owner's.
 * The main repository of a worktree counts too; Claude Code turns to it when the worktree has none.
 */
export async function foldersWithProjectSkills(folder: string, home: string): Promise<string[]> {
  const isHome = (path: string) => relative(home, path) === "";
  const folders: string[] = [];
  for (const above of foldersUpFrom(folder)) {
    if (isHome(above)) break;
    folders.push(above);
    if (!(await exists(join(above, ".git")))) continue;
    const { projectRoot } = await findProject(above);
    return [...new Set([...folders, projectRoot])].filter((path) => !isHome(path));
  }
  return folders;
}

/** The repository the folder belongs to; for a worktree the main one. Without git the folder. */
export async function findProject(folder: string): Promise<{ projectRoot: string; place: string }> {
  for (const above of foldersUpFrom(folder)) {
    const git = join(above, ".git");
    const found = await stat(git).catch(() => null);
    if (found === null) continue;
    const projectRoot = found.isDirectory() ? above : ((await mainRepository(above, git)) ?? above);
    return { projectRoot, place: join(projectRoot, relative(above, folder)) };
  }
  return { projectRoot: folder, place: folder };
}

/** A worktree's `.git` is a file that names its folder inside the main repository's `.git`. */
async function mainRepository(worktree: string, gitFile: string): Promise<string | null> {
  try {
    const target = /^gitdir:\s*(.+?)\s*$/m.exec(await readFile(gitFile, "utf8"))?.[1];
    if (target === undefined) return null;
    const gitDir = resolve(worktree, target);
    const common = resolve(gitDir, (await readFile(join(gitDir, "commondir"), "utf8")).trim());
    return basename(common) === ".git" ? dirname(common) : null;
  } catch {
    return null;
  }
}

export async function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  );
}
