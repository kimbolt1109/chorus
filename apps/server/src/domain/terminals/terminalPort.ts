import type { RpcParams, RpcResult } from "@chorus/core";

export interface PtyHandle {
  readonly pid: number;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(): void;
  onData(listener: (chunk: string) => void): () => void;
  onExit(listener: (info: { exitCode: number; signal?: number }) => void): () => void;
}

export interface SpawnPtyOptions {
  cwd: string;
  cols: number;
  rows: number;
  shell?: string;
}

export interface PtySpawner {
  spawn(options: SpawnPtyOptions): PtyHandle;
}

export interface OpenTerminalSummary {
  id: string;
  /** The folder the shell runs in, e.g. the project folder name. */
  label: string;
}

export interface TerminalServicePort {
  open(params: RpcParams<"terminals.open">): Promise<RpcResult<"terminals.open">>;
  input(params: RpcParams<"terminals.input">): { ok: true };
  resize(params: RpcParams<"terminals.resize">): { ok: true };
  close(params: RpcParams<"terminals.close">): { ok: true };
  /** Closes every terminal opened on `threadId` and returns how many were closed. */
  closeByThread(threadId: string): number;
  /** Closes every terminal opened on `projectId` and returns how many were closed. */
  closeByProject(projectId: string): number;
  /** Open shells, oldest first, so the Maintenance panel can list and stop them. */
  listOpenTerminals(): OpenTerminalSummary[];
  shutdown(): void;
}
