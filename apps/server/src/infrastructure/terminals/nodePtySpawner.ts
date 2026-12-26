import { spawn as spawnPty, type IPty } from "node-pty";

import type { PtyHandle, PtySpawner, SpawnPtyOptions } from "@/domain/terminals/terminalPort.js";
import { findOnPath } from "@/infrastructure/process/findExecutable.js";
import type { Logger } from "@/lib/logger.js";

export interface NodePtySpawnerDeps {
  env: Record<string, string | undefined>;
  platform?: NodeJS.Platform;
  logger: Logger;
  /** Internal test seam; defaults to node-pty's spawn. */
  spawn?: typeof spawnPty;
}

export interface ResolvedShell {
  file: string;
  args: string[];
}

export class NodePtySpawner implements PtySpawner {
  private readonly platform: NodeJS.Platform;
  private readonly spawnImpl: typeof spawnPty;

  constructor(private readonly deps: NodePtySpawnerDeps) {
    this.platform = deps.platform ?? process.platform;
    this.spawnImpl = deps.spawn ?? spawnPty;
  }

  spawn(options: SpawnPtyOptions): PtyHandle {
    const { file, args } = resolveShell(options.shell, this.deps.env, this.platform);
    const env = buildPtyEnv(this.deps.env);
    this.deps.logger.debug("spawning pty", {
      file,
      args,
      cwd: options.cwd,
      cols: options.cols,
      rows: options.rows,
    });
    const pty = this.spawnImpl(file, args, {
      name: "xterm-256color",
      cols: options.cols,
      rows: options.rows,
      cwd: options.cwd,
      env,
    });
    return wrapPty(pty, this.platform === "win32", this.deps.logger);
  }
}

export function createNodePtySpawner(deps: NodePtySpawnerDeps): PtySpawner {
  return new NodePtySpawner(deps);
}

export function resolveShell(
  requestedShell: string | undefined,
  env: Record<string, string | undefined>,
  platform: NodeJS.Platform = process.platform,
): ResolvedShell {
  const file = pickShellExecutable(requestedShell, env, platform);
  const args = isWindowsPowerShell(file) ? ["-NoLogo"] : [];
  return { file, args };
}

export function buildPtyEnv(env: Record<string, string | undefined>): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) result[key] = value;
  }
  return result;
}

function pickShellExecutable(
  requestedShell: string | undefined,
  env: Record<string, string | undefined>,
  platform: NodeJS.Platform,
): string {
  if (requestedShell !== undefined && requestedShell.trim() !== "") {
    return requestedShell;
  }
  if (platform === "win32") {
    const powerShell = findOnPath(["powershell.exe"], { env, platform });
    if (powerShell !== null) return powerShell;
    return readEnvValue(env, "COMSPEC", platform) ?? "cmd.exe";
  }
  return readEnvValue(env, "SHELL", platform) ?? "/bin/sh";
}

function isWindowsPowerShell(file: string): boolean {
  const base = file.split(/[\\/]/).at(-1)?.toLowerCase() ?? "";
  return base === "powershell.exe" || base === "powershell";
}

function readEnvValue(
  env: Record<string, string | undefined>,
  key: string,
  platform: NodeJS.Platform,
): string | undefined {
  if (platform !== "win32") {
    const value = env[key];
    return value !== undefined && value !== "" ? value : undefined;
  }
  const wanted = key.toLowerCase();
  for (const [name, value] of Object.entries(env)) {
    if (name.toLowerCase() === wanted && value !== undefined && value !== "") {
      return value;
    }
  }
  return undefined;
}

/** The private part of node-pty's Windows terminal that `wrapPty` needs. */
interface WindowsAgent {
  /** Undefined while the shell runs. */
  readonly exitCode: number | undefined;
  releaseReader(): void;
}

/**
 * node-pty 1.1.0 reads a Windows terminal on a worker thread of about 16 MB, and only `kill()`
 * ends that thread: a shell that exits by itself leaves it behind. Calling `kill()` afterwards is
 * no answer, because it then stops processes by ids that Windows may have given out again. So the
 * thread is released through node-pty's private fields. Their shape is checked here, and
 * package.json pins the exact version.
 */
function windowsAgent(pty: IPty, logger: Logger): WindowsAgent | null {
  const agent: unknown = Reflect.get(pty, "_agent");
  if (typeof agent === "object" && agent !== null && "exitCode" in agent) {
    const reader: unknown = Reflect.get(agent, "_conoutSocketWorker");
    if (typeof reader === "object" && reader !== null && "dispose" in reader) {
      const { dispose } = reader;
      if (typeof dispose === "function") {
        return {
          get exitCode() {
            return typeof agent.exitCode === "number" ? agent.exitCode : undefined;
          },
          releaseReader: () => {
            dispose.call(reader);
          },
        };
      }
    }
  }
  logger.warn("node-pty has changed: a terminal that ends by itself will keep its reader thread");
  return null;
}

function wrapPty(pty: IPty, isWindows: boolean, logger: Logger): PtyHandle {
  const agent = isWindows ? windowsAgent(pty, logger) : null;
  if (agent !== null) pty.onExit(() => agent.releaseReader());
  let killed = false;
  return {
    get pid(): number {
      return pty.pid;
    },
    write(data: string): void {
      pty.write(data);
    },
    resize(cols: number, rows: number): void {
      pty.resize(cols, rows);
    },
    kill(): void {
      if (killed) return;
      killed = true;
      if (agent !== null && agent.exitCode !== undefined) {
        agent.releaseReader();
        return;
      }
      try {
        pty.kill();
      } catch (error) {
        logger.debug("ignoring error while killing pty", { pid: pty.pid, error });
      }
    },
    onData(listener: (chunk: string) => void): () => void {
      const disposable = pty.onData(listener);
      return () => {
        disposable.dispose();
      };
    },
    onExit(listener: (info: { exitCode: number; signal?: number }) => void): () => void {
      const disposable = pty.onExit(listener);
      return () => {
        disposable.dispose();
      };
    },
  };
}
