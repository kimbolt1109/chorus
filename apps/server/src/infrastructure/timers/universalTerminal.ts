import { execFile } from "node:child_process";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type {
  CurrentShellPort,
  MessageDispatcherPort,
  TerminalFocusPort,
  TerminalInfo,
  TerminalListerPort,
} from "@/domain/timers/timerModel.js";
import { ProviderError, ValidationError } from "@chorus/core";

const execFileAsync = promisify(execFile);

/** Prefix that keeps universal terminal handles distinct from Orca's `term_` handles. */
export const UNIVERSAL_HANDLE_PREFIX = "universal:";

export function universalHandle(pid: number): string {
  return `${UNIVERSAL_HANDLE_PREFIX}${pid}`;
}

/** Returns the PID encoded in a universal handle, or undefined for any other handle. */
export function parseUniversalHandle(handle: string): number | undefined {
  if (!handle.startsWith(UNIVERSAL_HANDLE_PREFIX)) {
    return undefined;
  }
  const raw = handle.slice(UNIVERSAL_HANDLE_PREFIX.length);
  if (!/^[1-9]\d*$/.test(raw)) {
    return undefined;
  }
  const pid = Number(raw);
  return Number.isSafeInteger(pid) ? pid : undefined;
}

interface HelperTerminal {
  readonly pid: number;
  readonly hwnd?: number;
  readonly title: string;
  readonly shell: string;
  readonly host: string;
  readonly agent?: string;
  readonly cwd?: string;
  readonly commandLine?: string;
  readonly preview?: string;
  readonly inputMode?: number;
  readonly isFocused?: boolean;
  readonly pids: readonly number[];
}

interface HelperList {
  readonly terminals?: readonly HelperTerminal[];
}

export interface UniversalTerminalOptions {
  /** Path to the compiled console helper (win-console-helper.exe); the caller passes it. */
  readonly helperPath: string;
  /** PID of the shell that launched `timer`; marked as the current terminal. */
  readonly currentShellPid?: number;
  readonly timeoutMs?: number;
  /** Test seam: replaces the helper process call. */
  readonly runHelper?: (args: readonly string[]) => Promise<string>;
}

const KNOWN_AGENT_KEYWORDS: Readonly<Record<string, readonly RegExp[]>> = {
  codex: [/\bcodex\b/i],
  claude: [/\bclaude\b/i],
  agy: [/\bagy\b/i, /\bantigravity\b/i],
  gemini: [/\bgemini\b/i],
  opencode: [/\bopencode\b/i],
  aider: [/\baider\b/i],
};

/**
 * Cleans up raw Windows console titles (such as `C:\Windows\System32\cmd.exe - agy ...`)
 * and avoids showing stale titles from a previous agent session when a different
 * agent is currently running in the same tab.
 */
export function formatTerminalTitle(
  rawTitle: string,
  agent: string | undefined,
  shell: string,
  project: string | undefined,
): string {
  const stripped = rawTitle
    .trim()
    .replace(/^[A-Za-z]:\\(?:[^\\]+\\)*(?:cmd|powershell|pwsh|bash|wsl)\.exe\s*-\s*/i, "")
    .replace(/\s{2,}/g, " ")
    .trim();

  if (agent) {
    // If another agent's stale title is left over on the tab (e.g. "Claude" while Codex is running),
    // replace it with an unambiguous label for the real running agent.
    for (const [otherAgent, patterns] of Object.entries(KNOWN_AGENT_KEYWORDS)) {
      if (otherAgent === agent) continue;
      if (patterns.some((pattern) => pattern.test(stripped))) {
        return project ? `${agent} (${project})` : agent;
      }
    }

    // Generic command-only title like "agy --dangerously-skip-permissions": attach project name
    // so multiple tabs running the same agent in different repos are immediately distinguishable.
    if (
      stripped === "" ||
      stripped.toLowerCase() === shell.toLowerCase() ||
      stripped.toLowerCase().startsWith(`${agent.toLowerCase()} `) ||
      stripped.toLowerCase() === agent.toLowerCase()
    ) {
      return project ? `${agent} · ${project}` : stripped || agent;
    }

    return stripped;
  }

  return stripped === "" ? shell : stripped;
}

/** Reads the current git branch from `.git/HEAD` without spawning a git subprocess. */
function detectGitBranch(dir: string, cache: Map<string, string | undefined>): string | undefined {
  if (cache.has(dir)) {
    return cache.get(dir);
  }

  let current = dir;
  for (let depth = 0; depth < 8; depth += 1) {
    const gitEntry = path.join(current, ".git");
    try {
      const stat = fsSync.statSync(gitEntry);
      let headPath: string | undefined;
      if (stat.isDirectory()) {
        headPath = path.join(gitEntry, "HEAD");
      } else if (stat.isFile()) {
        // Git worktree `.git` file points to `gitdir: <path>`.
        const pointer = fsSync.readFileSync(gitEntry, "utf8").trim();
        const match = /^gitdir:\s*(.+)$/i.exec(pointer);
        if (match?.[1]) {
          headPath = path.resolve(current, match[1].trim(), "HEAD");
        }
      }

      if (headPath) {
        const head = fsSync.readFileSync(headPath, "utf8").trim();
        const refMatch = /^ref:\s*refs\/heads\/(.+)$/.exec(head);
        const branch = refMatch?.[1] ?? (head.length >= 7 ? head.slice(0, 7) : undefined);
        cache.set(dir, branch);
        return branch;
      }
    } catch {
      // Not a git root at this level; walk up.
    }

    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }

  cache.set(dir, undefined);
  return undefined;
}

/**
 * Lists and messages terminals that Orca does not manage.
 *
 * The discovery and keystroke injection live in a small Windows helper
 * (`native/win-console-helper.cs`): a Node process cannot attach to another
 * console's input buffer, and a PowerShell helper would own a console of its
 * own and swallow the injected keys. Orca terminals are deliberately excluded
 * by the helper — they already have their own handle and delivery path.
 */
export class UniversalTerminalAdapter
  implements TerminalListerPort, MessageDispatcherPort, TerminalFocusPort, CurrentShellPort
{
  private readonly helperPath: string;
  private currentShellPid: number | undefined;
  private readonly timeoutMs: number;
  private readonly runHelper: (args: readonly string[]) => Promise<string>;

  constructor(options: UniversalTerminalOptions) {
    this.helperPath = options.helperPath;
    this.currentShellPid = options.currentShellPid;
    this.timeoutMs = options.timeoutMs ?? 20_000;
    this.runHelper = options.runHelper ?? ((args) => this.runHelperProcess(args));
  }

  setCurrentShellPid(pid: number | undefined): void {
    this.currentShellPid = pid !== undefined && Number.isInteger(pid) && pid > 0 ? pid : undefined;
  }

  async listTerminals(): Promise<readonly TerminalInfo[]> {
    let raw: string;
    try {
      raw = await this.runHelper(["list"]);
    } catch (err) {
      throw new ProviderError({
        class: "provider_error",
        message: `Failed to list universal terminals: ${err instanceof Error ? err.message : String(err)}`,
        retryable: false,
      });
    }

    let parsed: HelperList;
    try {
      parsed = JSON.parse(raw) as HelperList;
    } catch {
      throw new ProviderError({
        class: "provider_error",
        message: "Universal terminal helper returned invalid JSON",
        retryable: false,
      });
    }

    const branchCache = new Map<string, string | undefined>();
    const valid = (Array.isArray(parsed.terminals) ? parsed.terminals : []).filter(
      (terminal): terminal is HelperTerminal => isHelperTerminal(terminal),
    );

    const hasShellMatch =
      this.currentShellPid !== undefined &&
      valid.some((terminal) => terminal.pids.includes(this.currentShellPid!));

    return valid.map((terminal) => {
      const cwd = terminal.cwd?.trim() || undefined;
      const project = cwd ? path.basename(cwd) || cwd : "Universal terminals";
      const agent = terminal.agent?.trim() || undefined;
      const preview = terminal.preview?.trim() || undefined;
      const commandLine = terminal.commandLine?.trim() || undefined;
      const branch = cwd ? detectGitBranch(cwd, branchCache) : undefined;
      const isCurrent = hasShellMatch
        ? this.currentShellPid !== undefined && terminal.pids.includes(this.currentShellPid)
        : terminal.isFocused === true;

      return {
        handle: universalHandle(terminal.pid),
        title: formatTerminalTitle(
          terminal.title,
          agent,
          terminal.shell,
          cwd ? project : undefined,
        ),
        ...(cwd ? { worktreePath: cwd } : {}),
        project,
        ...(branch ? { branch } : {}),
        ...(preview ? { preview } : {}),
        agentIdentity: agent ?? terminal.shell,
        host: terminal.host || "Terminal",
        ...(commandLine ? { commandLine } : {}),
        connected: true,
        isCurrent,
        ...(terminal.isFocused !== undefined ? { isFocused: terminal.isFocused } : {}),
        source: "universal",
      };
    });
  }

  async sendMessage(handle: string, message: string): Promise<void> {
    const pid = parseUniversalHandle(handle);
    if (pid === undefined) {
      throw new ValidationError(`invalid universal terminal handle "${handle}"`);
    }

    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "orca-timer-"));
    const messagePath = path.join(tempDir, "message.txt");
    try {
      await fs.writeFile(messagePath, message, "utf8");
      await this.runHelper(["send", String(pid), messagePath]);
    } catch (err) {
      throw new ProviderError({
        class: "provider_error",
        message: `Failed to send message to universal terminal ${pid}: ${
          err instanceof Error ? err.message : String(err)
        }`,
        retryable: false,
      });
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  async focusTerminal(handle: string): Promise<void> {
    const pid = parseUniversalHandle(handle);
    if (pid === undefined) {
      throw new ValidationError(`invalid universal terminal handle "${handle}"`);
    }
    try {
      await this.runHelper(["focus", String(pid)]);
    } catch (err) {
      throw new ProviderError({
        class: "provider_error",
        message: `Failed to focus universal terminal ${pid}: ${
          err instanceof Error ? err.message : String(err)
        }`,
        retryable: false,
      });
    }
  }

  private async runHelperProcess(args: readonly string[]): Promise<string> {
    try {
      const { stdout } = await execFileAsync(this.helperPath, [...args], {
        timeout: this.timeoutMs,
        windowsHide: true,
        maxBuffer: 1024 * 1024,
      });
      return stdout;
    } catch (err) {
      const code =
        typeof err === "object" && err !== null && "code" in err
          ? (err as { code?: unknown }).code
          : undefined;
      if (code === "ENOENT") {
        throw new Error(
          `${path.basename(this.helperPath)} is missing. Run \`pnpm run build\` in the Uriel folder; it needs the .NET Framework compiler (csc.exe)`,
        );
      }
      const stderr =
        typeof err === "object" && err !== null && "stderr" in err
          ? (err as { stderr?: unknown }).stderr
          : undefined;
      if (typeof stderr === "string" && stderr.trim() !== "") {
        throw new Error(stderr.trim());
      }
      const detail = err instanceof Error ? err.message : String(err);
      throw new Error(detail);
    }
  }
}

function isHelperTerminal(value: unknown): value is HelperTerminal {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const terminal = value as Partial<HelperTerminal>;
  return (
    typeof terminal.pid === "number" &&
    Number.isInteger(terminal.pid) &&
    terminal.pid > 0 &&
    typeof terminal.title === "string" &&
    typeof terminal.shell === "string" &&
    typeof terminal.host === "string" &&
    Array.isArray(terminal.pids) &&
    terminal.pids.every((pid) => typeof pid === "number" && Number.isInteger(pid))
  );
}
