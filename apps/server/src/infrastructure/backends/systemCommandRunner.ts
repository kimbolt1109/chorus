import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";

import type {
  AuthLaunchResult,
  CommandResult,
  CommandRunner,
} from "@/domain/backends/backendPorts.js";
import { windowsProgram } from "@/infrastructure/process/windowsPrograms.js";

const execFileAsync = promisify(execFile);

const DEFAULT_TIMEOUT_MS = 8000;
const WHERE_TIMEOUT_MS = 5000;
const MAX_OUTPUT_BYTES = 1024 * 1024;
/** What cmd.exe returns when it cannot find the command, in any language of Windows. */
const CMD_NOT_FOUND_EXIT_CODE = 9009;
const NOT_RECOGNIZED = "is not recognized as an internal or external command";

type StartDetached = (command: string, args: readonly string[], env: NodeJS.ProcessEnv) => void;

export interface SystemCommandRunnerOptions {
  /** What the commands inherit: `Config.env`, which holds no secret of the server itself. */
  env: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  /** Test seam: replaces starting a detached process, so a test never opens a window. */
  startDetached?: StartDetached;
}

interface ExecFailure {
  code?: unknown;
  stdout?: unknown;
  stderr?: unknown;
}

/**
 * Runs the other tools' own commands (`claude --version`, `codex login status`) and opens their
 * sign-in in a new terminal window. On Windows a command goes through cmd.exe, so `.cmd` shims
 * that npm installs are found the way a person typing in a terminal would find them.
 */
export class SystemCommandRunner implements CommandRunner {
  private readonly platform: NodeJS.Platform;
  private readonly startDetached: StartDetached;
  private readonly env: NodeJS.ProcessEnv;

  constructor(options: SystemCommandRunnerOptions) {
    // The second part keeps cmd.exe from running a program that lies in the working folder.
    this.env = { ...options.env, NoDefaultCurrentDirectoryInExePath: "1" };
    this.platform = options.platform ?? process.platform;
    this.startDetached = options.startDetached ?? spawnDetached;
  }

  async run(
    command: string,
    args: readonly string[],
    timeoutMs = DEFAULT_TIMEOUT_MS,
  ): Promise<CommandResult> {
    try {
      const result =
        this.platform === "win32"
          ? await execFileAsync(windowsProgram("cmd"), ["/d", "/s", "/c", command, ...args], {
              env: this.env,
              timeout: timeoutMs,
              windowsHide: true,
              maxBuffer: MAX_OUTPUT_BYTES,
            })
          : await execFileAsync(command, [...args], {
              env: this.env,
              timeout: timeoutMs,
              maxBuffer: MAX_OUTPUT_BYTES,
            });
      return {
        found: true,
        exitCode: 0,
        stdout: result.stdout.trim(),
        stderr: result.stderr.trim(),
      };
    } catch (error) {
      const failure = toFailure(error);
      const stdout = typeof failure.stdout === "string" ? failure.stdout.trim() : "";
      const stderr = typeof failure.stderr === "string" ? failure.stderr.trim() : "";
      const combined = `${stdout}\n${stderr}`.toLowerCase();
      const missing =
        failure.code === "ENOENT" ||
        failure.code === CMD_NOT_FOUND_EXIT_CODE ||
        combined.includes(NOT_RECOGNIZED) ||
        (this.platform === "win32" && !(await this.existsOnPath(command)));

      return {
        found: !missing,
        exitCode: typeof failure.code === "number" ? failure.code : 1,
        stdout,
        stderr,
      };
    }
  }

  /**
   * cmd.exe words "command not found" in the language of Windows and exits with 1, the same code a
   * tool uses when it fails, so a failed command is looked up with where.exe, which answers by its
   * exit code in every language. It is asked for PATH only: by itself it also searches the folder
   * the server was started from.
   */
  private async existsOnPath(command: string): Promise<boolean> {
    try {
      await execFileAsync(windowsProgram("where"), [`$PATH:${command}`], {
        env: this.env,
        timeout: WHERE_TIMEOUT_MS,
        windowsHide: true,
        maxBuffer: MAX_OUTPUT_BYTES,
      });
      return true;
    } catch {
      return false;
    }
  }

  async launchInteractiveAuth(title: string, commandLine: string): Promise<AuthLaunchResult> {
    if (this.platform !== "win32") {
      return {
        command: commandLine,
        launched: false,
        message: `Run "${commandLine}" in your terminal to complete login.`,
      };
    }

    const script = [
      `Write-Host '=== Uriel: ${escapePowerShellSingleQuoted(title)} ===' -ForegroundColor Cyan`,
      `Write-Host 'Running: ${escapePowerShellSingleQuoted(commandLine)}' -ForegroundColor DarkGray`,
      "Write-Host ''",
      commandLine,
      "Write-Host ''",
      "Write-Host 'Finished. Return to Uriel and click Refresh.' -ForegroundColor Green",
      "Read-Host 'Press Enter to close this window'",
    ].join("; ");

    const start = ["/c", "start", `Uriel - ${title}`, windowsProgram("powershell")];
    this.startDetached(
      windowsProgram("cmd"),
      [...start, "-NoLogo", "-NoProfile", "-Command", script],
      this.env,
    );

    return {
      command: commandLine,
      launched: true,
      message: `Opened terminal running "${commandLine}". Complete login there, then click Refresh.`,
    };
  }
}

function toFailure(error: unknown): ExecFailure {
  if (typeof error !== "object" || error === null) return {};
  return {
    code: "code" in error ? error.code : undefined,
    stdout: "stdout" in error ? error.stdout : undefined,
    stderr: "stderr" in error ? error.stderr : undefined,
  };
}

function spawnDetached(command: string, args: readonly string[], env: NodeJS.ProcessEnv): void {
  const child = spawn(command, [...args], {
    env,
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  child.on("error", () => undefined);
  child.unref();
}

function escapePowerShellSingleQuoted(value: string): string {
  return value.replace(/'/g, "''");
}
