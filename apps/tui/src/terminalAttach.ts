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

/** Spawns an interactive external TUI (opencode, claude, codex, qwen, hermes) inheriting stdio. */
export async function attachTui(
  command: string,
  args: readonly string[] = [],
  options: AttachTuiOptions = {},
): Promise<AttachTuiResult> {
  const spawnFn = options.spawnFn ?? spawn;
  options.beforeSpawn?.();
  try {
    return await new Promise<AttachTuiResult>((resolve, reject) => {
      const child = spawnFn(command, [...args], {
        stdio: "inherit",
        ...(options.env !== undefined ? { env: options.env } : {}),
        ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
        shell: process.platform === "win32",
      });
      child.once("error", (error) => reject(error));
      child.once("exit", (exitCode, signal) => resolve({ exitCode, signal }));
    });
  } finally {
    options.afterExit?.();
  }
}
