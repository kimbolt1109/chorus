import {
  accessSync,
  closeSync,
  constants,
  openSync,
  readSync,
  realpathSync,
  statSync,
} from "node:fs";
import { mkdir, mkdtemp, rmdir, unlink, writeFile } from "node:fs/promises";
import { delimiter, dirname, extname, isAbsolute, join } from "node:path";

import type {
  McpServerSpec,
  OpenSessionOptions,
  PermissionMode,
  ProviderCapabilities,
  ProviderProfile,
} from "@chorus/core";

import { findOnPath, npmGlobalRoot } from "@/infrastructure/process/findExecutable.js";
import type { AdapterDeps } from "@/infrastructure/providers/adapterDeps.js";

import { settingsOverrides, type KeptSettings, type LaunchSettings } from "./claudeKeptSettings.js";

const STREAM_ARGS = [
  "-p",
  "--input-format",
  "stream-json",
  "--output-format",
  "stream-json",
  "--verbose",
  "--include-partial-messages",
  "--replay-user-messages",
  "--permission-prompt-tool",
  "stdio",
];
const NO_USER_SETTINGS = ["--setting-sources", "project,local"];
const NO_OTHER_MCP = "--strict-mcp-config";
const LEAN_ARGS = [...NO_USER_SETTINGS, NO_OTHER_MCP];
/** Windows takes 32,767 characters for the whole command line. */
const MAX_INLINE_SETTINGS = 1_000;

const PERMISSION_MODES = {
  plan: "plan",
  ask: "default",
  edits: "acceptEdits",
  auto: "auto",
  full: "bypassPermissions",
} satisfies Record<PermissionMode, string>;

export const CLAUDE_CAPABILITIES: ProviderCapabilities = {
  permissionModes: ["plan", "ask", "edits", "auto", "full"],
  supportsInterrupt: true,
  supportsResume: true,
  supportsFork: true,
  supportsSteer: false,
  supportsModelSwitch: true,
  supportsModeSwitch: true,
  supportsApprovals: true,
  supportsQuestions: true,
  supportsSystemPromptAppend: true,
  supportsMcpInjection: true,
  supportsImages: false,
  lightThreads: "keepsProject",
  streamsCommandOutput: false,
  hasBackgroundWork: true,
  reportsQuota: true,
};

const SCRUBBED = new Set([
  "CLAUDECODE",
  "CLAUDE_CODE_SESSION_ID",
  "CLAUDE_CODE_HOST_SESSION_ID",
  "CLAUDE_CODE_CHILD_SESSION",
  "CLAUDE_CODE_SESSION_ATTENDED",
  "CLAUDE_CODE_MESSAGING_SOCKET",
  "CLAUDE_CODE_MESSAGING_TOKEN",
  "CLAUDE_CODE_EXECPATH",
  "CLAUDE_CODE_DESKTOP_APP_VERSION",
  "CLAUDE_CODE_BRIDGE_SESSION_ID",
  "CLAUDE_CODE_CHILD_NOTES_DIR",
  "CLAUDE_EFFORT",
  "CLAUDE_PID",
  "CLAUDE_AGENT_SDK_VERSION",
  "CLAUDE_PLUGIN_DATA",
  "ELECTRON_RUN_AS_NODE",
]);
const ENTRYPOINT = "CLAUDE_CODE_ENTRYPOINT";

export function claudeEnv(env: AdapterDeps["env"]): AdapterDeps["env"] {
  const entries = Object.entries(env).filter(([name]) => {
    const key = name.toUpperCase();
    return !SCRUBBED.has(key) && key !== ENTRYPOINT;
  });
  return { ...Object.fromEntries(entries), [ENTRYPOINT]: "chorus" };
}

export function sessionEnv(
  env: AdapterDeps["env"],
  options: Pick<OpenSessionOptions, "disableMemory">,
): AdapterDeps["env"] {
  return options.disableMemory === true ? { ...env, CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" } : env;
}

export function resolveClaude(
  profile: ProviderProfile,
  env: AdapterDeps["env"],
  platform: NodeJS.Platform = process.platform,
): string | null {
  const windows = platform === "win32";
  if (profile.binaryPath !== null) {
    return isAbsolute(profile.binaryPath) && isNative(profile.binaryPath, windows)
      ? profile.binaryPath
      : null;
  }
  const native = findOnPath(["claude"], { env, platform });
  if (native !== null && isNative(native, windows)) return native;

  const path = Object.entries(env).find(
    ([key, value]) => key.toUpperCase() === "PATH" && value !== undefined,
  )?.[1];
  const directories = (path ?? "")
    .split(delimiter)
    .map((dir) => dir.trim().replace(/^"(.*)"$/, "$1"))
    .filter(isAbsolute);
  if (!windows) {
    for (const directory of directories) {
      const candidate = join(directory, "claude");
      if (isNative(candidate, false)) return candidate;
    }
    return null;
  }
  for (const directory of directories) {
    if (!["claude.cmd", "claude.ps1", "claude"].some((shim) => isFile(join(directory, shim))))
      continue;
    const exe = packageBinary(join(directory, "node_modules"));
    if (isFile(exe)) return exe;
  }
  const npmRoot = npmGlobalRoot(env, platform);
  if (npmRoot !== null && directories.includes(dirname(npmRoot))) {
    const exe = packageBinary(npmRoot);
    if (isFile(exe)) return exe;
  }
  return null;
}

function packageBinary(npmRoot: string): string {
  return join(npmRoot, "@anthropic-ai", "claude-code", "bin", "claude.exe");
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

const NATIVE_HEADERS = new Set([
  0x7f454c46, // ELF
  0xfeedface,
  0xfeedfacf,
  0xcefaedfe,
  0xcffaedfe, // Mach-O
  0xcafebabe,
  0xbebafeca,
  0xcafebabf,
  0xbfbafeca, // Universal Mach-O
]);
const SCRIPT_EXTENSIONS = [".bat", ".cmd", ".ps1", ".sh"];

function isNative(path: string, windows: boolean): boolean {
  const extension = extname(path).toLowerCase();
  if (windows) return extension === ".exe" && isFile(path);
  if (SCRIPT_EXTENSIONS.includes(extension) || !isFile(path)) return false;
  try {
    const target = realpathSync(path);
    if (SCRIPT_EXTENSIONS.includes(extname(target).toLowerCase())) return false;
    accessSync(target, constants.X_OK);
    // Trust executable metadata in the CLI's private directory without opening its files.
    if (target.split(/[\\/]/).includes(".claude")) return true;
    const file = openSync(target, "r");
    try {
      const magic = Buffer.alloc(4);
      return (
        readSync(file, magic, 0, magic.length, 0) === magic.length &&
        NATIVE_HEADERS.has(magic.readUInt32BE())
      );
    } finally {
      closeSync(file);
    }
  } catch {
    return false;
  }
}

export function isLeanSession(
  profileLean: boolean,
  options: Pick<OpenSessionOptions, "lean">,
): boolean {
  return profileLean || options.lean === true;
}

/** Never for a profile the owner made lean: it leaves their settings out of every session. */
export function keepsUserSettings(
  profileLean: boolean,
  options: Pick<OpenSessionOptions, "lean" | "keepUserSettings">,
): boolean {
  return !profileLean && options.lean === true && options.keepUserSettings === true;
}

/** Only beside the user's settings, where servers can be left out by name. */
export function keepsProjectServers(
  profileLean: boolean,
  options: Pick<OpenSessionOptions, "lean" | "keepUserSettings" | "keepProjectServers">,
): boolean {
  return keepsUserSettings(profileLean, options) && options.keepProjectServers === true;
}

export function permissionMode(mode: PermissionMode): string {
  return PERMISSION_MODES[mode];
}

export function passiveArgs(): string[] {
  return [
    ...STREAM_ARGS,
    "--no-session-persistence",
    ...LEAN_ARGS,
    "--mcp-config",
    JSON.stringify(mcpConfig([])),
  ];
}

export interface LaunchParts {
  prompt?: string;
  mcp?: string;
  /** Settings that win over the user's and the project's: JSON, or the path of a file with it. */
  settings?: string;
  /** What a lean session keeps of the user's settings; absent when it reads none of them. */
  kept?: KeptSettings;
  policy?: LaunchSettings["policy"];
}

function leanArgs(kept: KeptSettings | undefined): string[] {
  if (kept === undefined || kept.standIn !== undefined) return LEAN_ARGS;
  return kept.servers === undefined ? [NO_OTHER_MCP] : [];
}

export function sessionArgs(
  options: OpenSessionOptions,
  lean: boolean,
  { prompt, mcp, settings, kept, policy }: LaunchParts = {},
): string[] {
  const overrides = settings ?? settingsOverrides(options.disableHooks === true);
  const args = [...STREAM_ARGS, "--model", options.model.model];
  if (options.model.effort !== undefined) args.push("--effort", options.model.effort);
  args.push("--permission-mode", permissionMode(options.mode));
  if (options.mode === "full") args.push("--allow-dangerously-skip-permissions");
  if (options.resume !== undefined) {
    args.push("--resume", options.resume.nativeSessionId);
    if (options.resume.fork) args.push("--fork-session");
  }
  args.push("--forward-subagent-text");
  if (lean) args.push(...leanArgs(kept));
  if (overrides !== null) args.push("--settings", overrides);
  // Claude Code 2.1.358 takes this one only as JSON and passes over the path of a file.
  if (policy !== undefined) args.push("--managed-settings", JSON.stringify(policy));
  if (prompt !== undefined) args.push("--append-system-prompt-file", prompt);
  if (mcp !== undefined) args.push("--mcp-config", mcp);
  return args;
}

export function mcpConfig(servers: McpServerSpec[]) {
  return {
    mcpServers: Object.fromEntries(
      servers.map(({ name, transport, ...options }) => [name, { type: transport, ...options }]),
    ),
  };
}

export interface SessionExtras extends LaunchSettings {
  /** Entries for the MCP file that replace servers the owner set up, by name. */
  ownerServers?: Readonly<Record<string, unknown>>;
}

export async function prepareSessionArgs(
  options: OpenSessionOptions,
  lean: boolean,
  dataDir: string,
  { kept, policy, ownerServers = {} }: SessionExtras = {},
) {
  const overrides = settingsOverrides(options.disableHooks === true, kept) ?? undefined;
  const hasPrompt = options.systemPromptAppend !== undefined && options.systemPromptAppend !== "";
  const { mcpServers } = mcpConfig(options.mcpServers ?? []);
  const servers = { ...ownerServers, ...mcpServers };
  const needsMcp = lean || Object.keys(servers).length > 0;
  if (!hasPrompt && !needsMcp) {
    const args = sessionArgs(options, lean, { settings: overrides, kept, policy });
    return { args, cleanup: async () => {} };
  }
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  const dir = await mkdtemp(join(dataDir, "claude-"));
  const written: string[] = [];
  async function put(name: string, content: string): Promise<string> {
    const path = join(dir, name);
    written.push(path);
    await writeFile(path, content, { encoding: "utf8", mode: 0o600, flag: "wx" });
    return path;
  }
  async function cleanup(): Promise<void> {
    for (const path of written) {
      await unlink(path).catch((error: unknown) => {
        if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
      });
    }
    await rmdir(dir);
  }
  try {
    const prompt = hasPrompt
      ? await put("system-prompt.txt", options.systemPromptAppend ?? "")
      : undefined;
    const mcp = needsMcp
      ? await put("mcp.json", JSON.stringify({ mcpServers: servers }))
      : undefined;
    const isPrivate = kept?.standIn !== undefined;
    const settings =
      overrides !== undefined && (isPrivate || overrides.length > MAX_INLINE_SETTINGS)
        ? await put("settings.json", overrides)
        : overrides;
    const parts = { prompt, mcp, settings, kept, policy };
    return { args: sessionArgs(options, lean, parts), cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}
