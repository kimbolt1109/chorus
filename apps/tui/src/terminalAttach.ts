import { spawn } from "node:child_process";

export interface AttachTuiOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly cwd?: string;
  readonly spawnFn?: typeof spawn;
  readonly beforeSpawn?: () => void;
  readonly afterExit?: () => void;
}

export interface AttachTuiResult {
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
}

/**
 * Ctrl+C reaches every program that shares the console. While another program owns the screen it is
 * meant for that program, so it must not end this one and the server behind it.
 */
export async function withoutInterrupts<T>(run: () => Promise<T>): Promise<T> {
  const ignore = (): void => undefined;
  process.on("SIGINT", ignore);
  try {
    return await run();
  } finally {
    process.off("SIGINT", ignore);
  }
}

/** Spawns an interactive external TUI (opencode, claude, codex, qwen, hermes) inheriting stdio. */
export async function attachTui(
  command: string,
  args: readonly string[] = [],
  options: AttachTuiOptions = {},
): Promise<AttachTuiResult> {
  const spawnFn = options.spawnFn ?? spawn;
  options.beforeSpawn?.();
  try {
    return await withoutInterrupts(
      () =>
        new Promise<AttachTuiResult>((resolve, reject) => {
          const child = spawnFn(command, [...args], {
            stdio: "inherit",
            ...(options.env !== undefined ? { env: options.env } : {}),
            ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
            shell: process.platform === "win32",
          });
          child.once("error", (error) => reject(error));
          child.once("exit", (exitCode, signal) => resolve({ exitCode, signal }));
        }),
    );
  } finally {
    options.afterExit?.();
  }
}
