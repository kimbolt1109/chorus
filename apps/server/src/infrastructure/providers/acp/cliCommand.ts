import { mkdirSync } from "node:fs";

import type { CliExit, SpawnCliOptions } from "@/infrastructure/process/cliProcess.js";
import type { AdapterDeps } from "@/infrastructure/providers/adapterDeps.js";
import { failureText } from "@/infrastructure/providers/acp/redact.js";

/** What a flavor needs to run its short commands (version, models, quota). */
export interface CliContext {
  deps: AdapterDeps;
  binary: string;
  profileId: string;
  timeoutMs: number;
  /** Replaces `deps.env` for these commands. */
  env?: Record<string, string | undefined>;
}

const VERSION_PATTERN = /\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?/;

export interface CliRun {
  lines: string[];
  stderr: string;
  /** Null when the command had to be killed after `timeoutMs`. */
  exit: CliExit | null;
  timedOut: boolean;
}

/**
 * Runs a short-lived CLI command (version, model list, quota) to completion. A command that
 * outlives `timeoutMs` is killed together with its children, because the CLIs these adapters
 * drive have been seen to hang on a plain `--version`. Stdin is closed straight away.
 */
export async function runCli(
  deps: AdapterDeps,
  spec: SpawnCliOptions,
  timeoutMs: number,
): Promise<CliRun> {
  const proc = deps.spawn(spec);
  proc.closeStdin();
  const lines: string[] = [];
  const finished = (async (): Promise<CliExit> => {
    for await (const line of proc.lines) lines.push(line);
    return proc.exited;
  })();
  finished.catch(() => undefined);

  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), timeoutMs);
  });
  try {
    const outcome = await Promise.race([finished, timeout]);
    if (outcome === "timeout") {
      await proc
        .terminate(0)
        .catch((error: unknown) =>
          deps.logger.warn("could not stop a command that timed out", { error }),
        );
      return { lines, stderr: proc.stderrTail(), exit: null, timedOut: true };
    }
    return { lines, stderr: proc.stderrTail(), exit: outcome, timedOut: false };
  } finally {
    clearTimeout(timer);
  }
}

/** A command spec for `binary args...` that runs from Chorus's data directory with the user's env. */
export function shortCommand(context: CliContext, args: string[]): SpawnCliOptions {
  mkdirSync(context.deps.dataDir, { recursive: true });
  return {
    command: context.binary,
    args,
    cwd: context.deps.dataDir,
    env: context.env ?? context.deps.env,
    stderrTailBytes: 8192,
  };
}

/** `<binary> --version`: the version number when one can be found, plus a warning on trouble. */
export async function readCliVersion(
  context: CliContext,
): Promise<{ version: string | null; warnings: string[] }> {
  const run = await runCli(context.deps, shortCommand(context, ["--version"]), context.timeoutMs);
  if (run.timedOut) {
    return { version: null, warnings: [`--version did not finish within ${context.timeoutMs} ms`] };
  }
  const firstLine = run.lines.find((line) => line.trim() !== "")?.trim();
  if (run.exit?.code !== 0 || firstLine === undefined) {
    const detail = failureText(run.stderr.trim(), 300);
    return { version: null, warnings: [`--version failed (exit ${run.exit?.code}): ${detail}`] };
  }
  return { version: VERSION_PATTERN.exec(firstLine)?.[0] ?? firstLine, warnings: [] };
}
