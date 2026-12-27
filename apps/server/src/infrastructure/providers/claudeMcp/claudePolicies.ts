import { readEnv } from "@/infrastructure/process/findExecutable.js";

import { exists, type Environment } from "./claudeConfigFiles.js";

const REGISTRY_KEYS = ["HKLM", "HKCU"].map((root) => `${root}\\SOFTWARE\\Policies\\ClaudeCode`);
const PREFERENCES = "/Library/Managed Preferences";
const PREFERENCES_FILE = "com.anthropic.claudecode.plist";

/** Runs `reg query` for a key and returns its exit code; null when it did not run. */
export type AskRegistry = (key: string, env: Environment) => Promise<number | null>;

/**
 * Whether an organisation keeps rules for Claude Code outside its settings files: in the Windows
 * registry or in the managed preferences of a Mac. Looked up once, since that takes a program.
 */
export class ClaudePolicies {
  private found: Promise<boolean | null> | null = null;

  constructor(
    private readonly platform: NodeJS.Platform,
    private readonly askRegistry: AskRegistry,
    private readonly fileExists: (path: string) => Promise<boolean> = exists,
  ) {}

  /** Also true while nobody can tell: Uriel then changes nothing. */
  async exist(env: Environment): Promise<boolean> {
    this.found ??= this.look(env);
    const found = await this.found;
    if (found === null) this.found = null;
    return found ?? true;
  }

  private async look(env: Environment): Promise<boolean | null> {
    if (this.platform === "win32") {
      const codes = await Promise.all(REGISTRY_KEYS.map((key) => this.askRegistry(key, env)));
      return codes.includes(null) ? null : codes.includes(0);
    }
    if (this.platform !== "darwin") return false;
    const user = readEnv(env, "USER", this.platform);
    const folders = user ? [PREFERENCES, `${PREFERENCES}/${user}`] : [PREFERENCES];
    const files = folders.map((folder) => this.fileExists(`${folder}/${PREFERENCES_FILE}`));
    return (await Promise.all(files)).includes(true);
  }
}
