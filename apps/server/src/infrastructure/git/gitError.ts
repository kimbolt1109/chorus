import { AppError, type ErrorCode } from "@chorus/core";

export const MAX_STDERR_CHARS = 2000;

export interface GitErrorOptions {
  code?: ErrorCode;
  stderr?: string;
  exitCode?: number | null;
  cause?: unknown;
}

/** A git or gh invocation failed; `stderr` is the tool's own message, trimmed to its last 2000 chars. */
export class GitError extends AppError {
  readonly stderr: string;
  readonly exitCode: number | null;

  constructor(message: string, options: GitErrorOptions = {}) {
    const stderr = tailOf(options.stderr ?? "");
    super(options.code ?? "internal", stderr === "" ? message : `${message}: ${stderr}`, {
      cause: options.cause,
    });
    this.stderr = stderr;
    this.exitCode = options.exitCode ?? null;
  }
}

/** A command printed more than the output buffer holds. */
export class GitOutputTooLargeError extends GitError {}

export function tailOf(text: string): string {
  const trimmed = text.trim();
  return trimmed.length <= MAX_STDERR_CHARS ? trimmed : trimmed.slice(-MAX_STDERR_CHARS).trim();
}
