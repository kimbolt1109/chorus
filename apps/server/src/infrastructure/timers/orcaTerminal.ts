import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import type {
  MessageDispatcherPort,
  TerminalFocusPort,
  TerminalInfo,
  TerminalListerPort,
} from "@/domain/timers/timerModel.js";
import { windowsProgram } from "@/infrastructure/process/windowsPrograms.js";
import { ProviderError } from "@chorus/core";

import { orcaBatchArguments } from "./orcaBatchCommand.js";

const execFileAsync = promisify(execFile);

interface OrcaTerminalListOutput {
  readonly ok?: boolean;
  readonly error?: { readonly message?: string };
  readonly result?: {
    readonly terminals?: ReadonlyArray<{
      readonly handle?: string;
      readonly title?: string;
      readonly worktreePath?: string;
      readonly branch?: string;
      readonly preview?: string;
      readonly agentIdentity?: string;
      readonly connected?: boolean;
    }>;
  };
}

interface OrcaSendOutput {
  readonly ok?: boolean;
  readonly error?: { readonly code?: string; readonly message?: string };
}

export interface OrcaPaneNode {
  readonly type?: string;
  readonly handle?: string;
  readonly leafId?: string;
  readonly active?: boolean;
  readonly activeLeafId?: string;
  readonly activeTabId?: string;
  readonly tabs?: ReadonlyArray<{
    readonly tabId?: string;
    readonly activeLeafId?: string;
    readonly panes?: OrcaPaneNode;
  }>;
  readonly panes?: ReadonlyArray<OrcaPaneNode>;
}

/** Strips the `refs/heads/` prefix so branches read as `master`, `feat/x`. */
function shortBranch(branch?: string): string | undefined {
  return branch?.replace(/^refs\/heads\//, "");
}

/** Finds a leaf handle matching `activeLeafId` or `active === true` anywhere inside a pane subtree. */
function findInPaneTree(node: OrcaPaneNode | undefined, activeLeafId?: string): string | undefined {
  if (!node) return undefined;

  if (node.type === "terminal") {
    if (node.active === true || (activeLeafId !== undefined && node.leafId === activeLeafId)) {
      return node.handle;
    }
    return undefined;
  }

  for (const child of node.panes ?? []) {
    const found = findInPaneTree(child, activeLeafId);
    if (found) return found;
  }
  return undefined;
}

/** Finds the handle of the pane that is visually in front within an active-worktree layout. */
export function findActiveHandle(root: OrcaPaneNode | undefined): string | undefined {
  if (!root) return undefined;
  if (root.type === "terminal" && root.active === true) {
    return root.handle;
  }

  const tab =
    root.tabs?.find((t) => t.tabId === root.activeTabId) ??
    (root.activeTabId === undefined ? root.tabs?.[0] : undefined);
  if (tab?.panes) {
    const inTab = findInPaneTree(tab.panes, tab.activeLeafId);
    if (inTab) return inTab;
  }

  for (const child of root.panes ?? []) {
    const found = findActiveHandle(child);
    if (found) return found;
  }
  return undefined;
}

export interface OrcaTerminalAdapterOptions {
  /** Only true when explicitly pinned via `APP_ORCA_TERMINAL_HANDLE`. */
  readonly pinned?: boolean;
  /** Test seam: replaces process execution. */
  readonly runCli?: (args: readonly string[]) => Promise<string>;
}

export class OrcaTerminalAdapter
  implements MessageDispatcherPort, TerminalListerPort, TerminalFocusPort
{
  private readonly pinned: boolean;
  private readonly runCliFn: (args: readonly string[]) => Promise<string>;

  constructor(
    private readonly cliPath: string,
    private readonly currentTerminalHandle?: string,
    options: OrcaTerminalAdapterOptions = {},
  ) {
    this.pinned = options.pinned ?? false;
    this.runCliFn = options.runCli ?? ((args) => this.execCli(args));
  }

  private async execCli(args: readonly string[]): Promise<string> {
    const needsCmdWrapper =
      process.platform === "win32" && /\.(cmd|bat)$/i.test(this.cliPath.trim());

    const execOptions = {
      timeout: 15_000,
      windowsHide: true,
      maxBuffer: 2 * 1024 * 1024,
    };

    try {
      if (needsCmdWrapper) {
        const { stdout } = await execFileAsync(
          windowsProgram("cmd"),
          orcaBatchArguments(this.cliPath.trim(), args),
          { ...execOptions, windowsVerbatimArguments: true },
        );
        return stdout;
      }

      const { stdout } = await execFileAsync(this.cliPath, [...args], execOptions);
      return stdout;
    } catch (err) {
      // Orca CLI may exit non-zero while still writing a structured JSON error to stdout.
      if (typeof err === "object" && err !== null && "stdout" in err) {
        const rawStdout = (err as { stdout?: unknown }).stdout;
        if (typeof rawStdout === "string") {
          const trimmed = rawStdout.trim();
          if (trimmed.startsWith("{")) {
            try {
              const parsed = JSON.parse(trimmed) as {
                readonly ok?: boolean;
                readonly error?: { readonly message?: string };
              };
              if (parsed.ok === false && parsed.error?.message) {
                throw new Error(parsed.error.message);
              }
            } catch (parseErr) {
              if (!(parseErr instanceof SyntaxError)) {
                throw parseErr;
              }
            }
          }
        }
      }
      throw err;
    }
  }

  private async runJson(args: readonly string[]): Promise<unknown> {
    const stdout = await this.runCliFn(args);
    return JSON.parse(stdout) as unknown;
  }

  async listTerminals(): Promise<readonly TerminalInfo[]> {
    try {
      const raw = (await this.runJson(["terminal", "list", "--json"])) as OrcaTerminalListOutput;
      if (raw.ok === false) {
        throw new Error(raw.error?.message ?? "Orca runtime unavailable");
      }
      const rawTerminals = raw.result?.terminals ?? [];

      // Explicit APP_ORCA_TERMINAL_HANDLE pins FRONT; otherwise always ask Orca's live
      // visual layout first and only fall back to an ambient ORCA_TERMINAL_HANDLE.
      const frontHandle =
        this.pinned && this.currentTerminalHandle
          ? this.currentTerminalHandle
          : ((await this.detectFrontTerminal().catch(() => undefined)) ??
            this.currentTerminalHandle);

      return rawTerminals
        .filter((t): t is { handle: string } & typeof t => typeof t.handle === "string")
        .map((t) => ({
          handle: t.handle,
          title: t.title ?? "Terminal",
          worktreePath: t.worktreePath,
          project: t.worktreePath ? path.basename(t.worktreePath) : undefined,
          branch: shortBranch(t.branch),
          preview: t.preview,
          agentIdentity: t.agentIdentity,
          host: "Orca",
          connected: t.connected,
          isCurrent: frontHandle !== undefined && t.handle === frontHandle,
          source: "orca",
        }));
    } catch (err) {
      throw new ProviderError({
        class: "provider_error",
        message: `Failed to query Orca terminals: ${err instanceof Error ? err.message : String(err)}`,
        retryable: false,
      });
    }
  }

  /** Resolves the front-most terminal of the active worktree via Orca's visual layout. */
  private async detectFrontTerminal(): Promise<string | undefined> {
    const raw = (await this.runJson([
      "terminal",
      "list",
      "--worktree",
      "active",
      "--include-visual-layouts",
      "--json",
    ])) as {
      readonly result?: {
        readonly visualLayouts?: ReadonlyArray<{ readonly root?: OrcaPaneNode }>;
      };
    };

    const layouts = raw.result?.visualLayouts ?? [];
    for (const layout of layouts) {
      const handle = findActiveHandle(layout.root);
      if (handle) return handle;
    }
    return undefined;
  }

  async sendMessage(terminalHandle: string, message: string): Promise<void> {
    try {
      const stdout = await this.runCliFn([
        "terminal",
        "send",
        "--terminal",
        terminalHandle,
        "--text",
        message,
        "--enter",
        "--wait-submit",
        "2",
        "--json",
      ]);

      const trimmed = stdout.trim();
      if (trimmed.startsWith("{")) {
        try {
          const parsed = JSON.parse(trimmed) as OrcaSendOutput;
          if (parsed.ok === false) {
            throw new Error(parsed.error?.message ?? "Orca rejected terminal send");
          }
        } catch (parseErr) {
          if (parseErr instanceof SyntaxError) {
            // Non-JSON stdout from an older Orca CLI; exit code 0 means success.
          } else {
            throw parseErr;
          }
        }
      }
    } catch (err) {
      throw new ProviderError({
        class: "provider_error",
        message: `Failed to send message to terminal ${terminalHandle}: ${err instanceof Error ? err.message : String(err)}`,
        retryable: false,
      });
    }
  }

  async focusTerminal(terminalHandle: string): Promise<void> {
    try {
      const stdout = await this.runCliFn([
        "terminal",
        "focus",
        "--terminal",
        terminalHandle,
        "--json",
      ]);
      const trimmed = stdout.trim();
      if (trimmed.startsWith("{")) {
        try {
          const parsed = JSON.parse(trimmed) as OrcaSendOutput;
          if (parsed.ok === false) {
            throw new Error(parsed.error?.message ?? "Orca rejected terminal focus");
          }
        } catch (parseErr) {
          if (!(parseErr instanceof SyntaxError)) {
            throw parseErr;
          }
        }
      }
    } catch (err) {
      throw new ProviderError({
        class: "provider_error",
        message: `Failed to focus Orca terminal ${terminalHandle}: ${err instanceof Error ? err.message : String(err)}`,
        retryable: false,
      });
    }
  }
}

export class InMemoryOrcaAdapter
  implements MessageDispatcherPort, TerminalListerPort, TerminalFocusPort
{
  readonly sentMessages: Array<{ terminalHandle: string; message: string; timestamp: number }> = [];
  readonly focusedHandles: string[] = [];

  constructor(public terminals: TerminalInfo[] = []) {}

  async listTerminals(): Promise<readonly TerminalInfo[]> {
    return this.terminals;
  }

  async sendMessage(terminalHandle: string, message: string): Promise<void> {
    this.sentMessages.push({
      terminalHandle,
      message,
      timestamp: Date.now(),
    });
  }

  async focusTerminal(terminalHandle: string): Promise<void> {
    this.focusedHandles.push(terminalHandle);
  }
}
