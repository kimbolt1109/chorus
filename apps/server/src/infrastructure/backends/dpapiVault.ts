import { spawn } from "node:child_process";

import { TokenVaultError, type TokenVault } from "@/domain/backends/tokenVault.js";
import { windowsProgram } from "@/infrastructure/process/windowsPrograms.js";

/** What a PowerShell run produced. `exitCode` is null when the process was killed. */
export interface PowerShellResult {
  stdout: string;
  exitCode: number | null;
}

/** Runs one script in PowerShell with `stdin` as its standard input. */
export type PowerShellRunner = (script: string, stdin: string) => Promise<PowerShellResult>;

export interface DpapiTokenVaultOptions {
  platform?: NodeJS.Platform;
  run?: PowerShellRunner;
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const NEEDS_WINDOWS_MESSAGE =
  "The token vault needs Windows: it seals tokens with the Windows Data Protection API.";
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

const READ_STDIN =
  "$ErrorActionPreference = 'Stop'; Add-Type -AssemblyName System.Security; " +
  "$ms = New-Object System.IO.MemoryStream; [Console]::OpenStandardInput().CopyTo($ms); ";

/** Seals the raw bytes of stdin and prints the result as base64. */
const PROTECT_SCRIPT =
  READ_STDIN +
  "$sealed = [System.Security.Cryptography.ProtectedData]::Protect($ms.ToArray(), $null, " +
  "[System.Security.Cryptography.DataProtectionScope]::CurrentUser); " +
  "[Console]::Out.Write([Convert]::ToBase64String($sealed))";

/** Unseals the base64 on stdin and prints the plaintext bytes as base64, so no code page is involved. */
const UNPROTECT_SCRIPT =
  READ_STDIN +
  "$b64 = [System.Text.Encoding]::ASCII.GetString($ms.ToArray()).Trim(); " +
  "$plain = [System.Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($b64), " +
  "$null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser); " +
  "[Console]::Out.Write([Convert]::ToBase64String($plain))";

/**
 * Seals tokens for the current Windows user (DPAPI, CurrentUser scope) through Windows PowerShell.
 * The token goes to PowerShell on standard input and never on the command line, where other
 * processes could read it.
 */
export class DpapiTokenVault implements TokenVault {
  private readonly platform: NodeJS.Platform;
  private readonly run: PowerShellRunner;

  constructor(options: DpapiTokenVaultOptions = {}) {
    this.platform = options.platform ?? process.platform;
    this.run = options.run ?? ((script, stdin) => runPowerShell(script, stdin, options.timeoutMs));
  }

  async protect(plain: string): Promise<string> {
    const result = await this.runChecked(PROTECT_SCRIPT, plain, "seal");
    const sealed = result.stdout.trim();
    if (sealed.length === 0 || !BASE64.test(sealed)) {
      throw new TokenVaultError("internal", "Windows returned an unreadable sealed token.");
    }
    return sealed;
  }

  async unprotect(sealed: string): Promise<string> {
    const result = await this.runChecked(UNPROTECT_SCRIPT, sealed, "unseal");
    const encoded = result.stdout.trim();
    if (!BASE64.test(encoded)) {
      throw new TokenVaultError("internal", "Windows returned an unreadable token.");
    }
    return Buffer.from(encoded, "base64").toString("utf8");
  }

  private async runChecked(
    script: string,
    stdin: string,
    action: "seal" | "unseal",
  ): Promise<PowerShellResult> {
    if (this.platform !== "win32") {
      throw new TokenVaultError("unsupported", NEEDS_WINDOWS_MESSAGE);
    }
    const result = await this.run(script, stdin);
    if (result.exitCode !== 0) {
      throw new TokenVaultError(
        "internal",
        `Windows could not ${action} the token (PowerShell exit code ${String(result.exitCode)}).`,
      );
    }
    return result;
  }
}

function runPowerShell(
  script: string,
  stdin: string,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
): Promise<PowerShellResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      windowsProgram("powershell"),
      ["-NoProfile", "-NonInteractive", "-Command", script],
      {
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    const chunks: Buffer[] = [];
    const timer = setTimeout(() => {
      child.kill();
      reject(new TokenVaultError("internal", "Windows did not answer in time."));
    }, timeoutMs);

    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    // The error output is drained and dropped: it can be in any code page and says nothing useful.
    child.stderr.resume();
    child.stdin.on("error", () => undefined);
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(new TokenVaultError("internal", "PowerShell could not be started.", { cause: error }));
    });
    child.on("close", (exitCode) => {
      clearTimeout(timer);
      resolve({ stdout: Buffer.concat(chunks).toString("utf8"), exitCode });
    });
    child.stdin.end(stdin, "utf8");
  });
}
