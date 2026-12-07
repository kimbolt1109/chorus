import { basename } from "node:path";

import {
  ConflictError,
  NotFoundError,
  ValidationError,
  type RpcParams,
  type RpcResult,
} from "@chorus/core";

import { terminalKey, type LiveOutputHub } from "@/domain/streams/liveOutput.js";
import type { Logger } from "@/lib/logger.js";

import type {
  OpenTerminalSummary,
  PtyHandle,
  PtySpawner,
  TerminalServicePort,
} from "./terminalPort.js";

const DEFAULT_MAX_TERMINALS = 32;
const MIN_COLS = 2;
const MAX_COLS = 500;
const MIN_ROWS = 1;
const MAX_ROWS = 200;

export interface TerminalServiceDeps {
  spawner: PtySpawner;
  liveOutput: LiveOutputHub;
  resolveCwd: (projectId: string | null, threadId?: string) => string;
  newId: () => string;
  logger: Logger;
  defaultShell?: string;
  maxTerminals?: number;
}

interface OpenTerminal {
  readonly id: string;
  /** The project the terminal was opened for, or null for a scratch thread. */
  readonly projectId: string | null;
  /** The thread the terminal was opened for; null when it was opened for a project only. */
  readonly threadId: string | null;
  /** The folder name the shell runs in, so the Maintenance panel can name it. */
  readonly label: string;
  readonly pty: PtyHandle;
  markClosed(): void;
  disposeData(): void;
  disposeExit(): void;
}

export class TerminalService implements TerminalServicePort {
  private readonly sessions = new Map<string, OpenTerminal>();
  private readonly maxTerminals: number;

  constructor(private readonly deps: TerminalServiceDeps) {
    this.maxTerminals = deps.maxTerminals ?? DEFAULT_MAX_TERMINALS;
  }

  async open(params: RpcParams<"terminals.open">): Promise<RpcResult<"terminals.open">> {
    validateDimensions(params.cols, params.rows);
    if (this.sessions.size >= this.maxTerminals) {
      throw new ConflictError(`Maximum number of open terminals (${this.maxTerminals}) reached`);
    }

    const cwd = this.deps.resolveCwd(params.projectId, params.threadId);
    const terminalId = this.deps.newId();
    const spawnOptions =
      this.deps.defaultShell === undefined
        ? { cwd, cols: params.cols, rows: params.rows }
        : { cwd, cols: params.cols, rows: params.rows, shell: this.deps.defaultShell };
    const pty = this.deps.spawner.spawn(spawnOptions);

    const key = terminalKey(terminalId);
    this.deps.liveOutput.replace(key, "");

    let closed = false;
    let exitedDuringSetup = false;
    let disposeData: (() => void) | undefined;
    let disposeExit: (() => void) | undefined;

    try {
      disposeData = pty.onData((chunk) => {
        if (closed) return;
        this.deps.liveOutput.append(key, chunk);
      });
      disposeExit = pty.onExit(({ exitCode, signal }) => {
        if (closed) return;
        closed = true;
        exitedDuringSetup = true;
        this.sessions.delete(terminalId);
        safeDispose(disposeData);
        safeDispose(disposeExit);
        this.deps.liveOutput.close(key);
        this.deps.logger.debug("terminal exited", {
          terminalId,
          pid: pty.pid,
          exitCode,
          signal,
        });
      });
    } catch (error) {
      closed = true;
      safeDispose(disposeData);
      safeDispose(disposeExit);
      safeKill(pty, this.deps.logger, terminalId);
      this.deps.liveOutput.close(key);
      throw error;
    }

    if (exitedDuringSetup) {
      safeDispose(disposeData);
      safeDispose(disposeExit);
    } else {
      this.sessions.set(terminalId, {
        id: terminalId,
        projectId: params.projectId,
        threadId: params.threadId ?? null,
        label: terminalLabel(cwd),
        pty,
        markClosed: () => {
          closed = true;
        },
        disposeData,
        disposeExit,
      });
    }

    this.deps.logger.debug("terminal opened", {
      terminalId,
      pid: pty.pid,
      cwd,
      cols: params.cols,
      rows: params.rows,
    });
    return { terminalId };
  }

  input(params: RpcParams<"terminals.input">): { ok: true } {
    const session = this.requireSession(params.terminalId);
    session.pty.write(params.data);
    return { ok: true };
  }

  resize(params: RpcParams<"terminals.resize">): { ok: true } {
    validateDimensions(params.cols, params.rows);
    const session = this.requireSession(params.terminalId);
    session.pty.resize(params.cols, params.rows);
    return { ok: true };
  }

  close(params: RpcParams<"terminals.close">): { ok: true } {
    const session = this.sessions.get(params.terminalId);
    if (session === undefined) return { ok: true };
    this.teardown(session);
    return { ok: true };
  }

  /** A settling thread drops the shells it no longer shows, so no idle process is left behind. */
  closeByThread(threadId: string): number {
    const bound = [...this.sessions.values()].filter((session) => session.threadId === threadId);
    for (const session of bound) this.teardown(session);
    return bound.length;
  }

  /** Closes every terminal opened on `projectId` (project-level or any thread in that project). */
  closeByProject(projectId: string): number {
    const bound = [...this.sessions.values()].filter((session) => session.projectId === projectId);
    for (const session of bound) this.teardown(session);
    return bound.length;
  }

  /** Open shells, oldest first, so the Maintenance panel can list and stop them. */
  listOpenTerminals(): OpenTerminalSummary[] {
    return [...this.sessions.values()].map((session) => ({
      id: session.id,
      label: session.label,
    }));
  }

  shutdown(): void {
    for (const session of [...this.sessions.values()]) {
      this.teardown(session);
    }
  }

  private requireSession(terminalId: string): OpenTerminal {
    const session = this.sessions.get(terminalId);
    if (session === undefined) {
      throw new NotFoundError("Terminal", terminalId);
    }
    return session;
  }

  private teardown(session: OpenTerminal): void {
    session.markClosed();
    this.sessions.delete(session.id);
    safeDispose(session.disposeData);
    safeDispose(session.disposeExit);
    safeKill(session.pty, this.deps.logger, session.id);
    this.deps.liveOutput.close(terminalKey(session.id));
    this.deps.logger.debug("terminal closed", { terminalId: session.id, pid: session.pty.pid });
  }
}

export function createTerminalService(deps: TerminalServiceDeps): TerminalServicePort {
  return new TerminalService(deps);
}

function validateDimensions(cols: number, rows: number): void {
  if (!Number.isInteger(cols) || cols < MIN_COLS || cols > MAX_COLS) {
    throw new ValidationError(
      `Terminal cols must be an integer between ${MIN_COLS} and ${MAX_COLS}, got ${cols}`,
    );
  }
  if (!Number.isInteger(rows) || rows < MIN_ROWS || rows > MAX_ROWS) {
    throw new ValidationError(
      `Terminal rows must be an integer between ${MIN_ROWS} and ${MAX_ROWS}, got ${rows}`,
    );
  }
}

/** The folder the shell runs in names the terminal, so two shells are easy to tell apart. */
function terminalLabel(cwd: string): string {
  const name = basename(cwd);
  return name === "" ? "Terminal" : name;
}

function safeDispose(dispose: (() => void) | undefined): void {
  if (dispose === undefined) return;
  try {
    dispose();
  } catch {
    // Disposing listeners during teardown should never block cleanup.
  }
}

function safeKill(pty: PtyHandle, logger: Logger, terminalId: string): void {
  try {
    pty.kill();
  } catch (error) {
    logger.debug("ignoring error while killing terminal", { terminalId, pid: pty.pid, error });
  }
}
