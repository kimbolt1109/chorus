import type { AdapterEvent, RequestDecision } from "./adapterEvents.js";
import type { ProviderCapabilities } from "./capabilities.js";
import type { ModelSelection } from "./models.js";
import type { PermissionMode } from "./permissionModes.js";
import type { ProviderProfile, ProviderStatus, UsageSnapshot } from "./profiles.js";
import type { Attachment } from "./turnItems.js";

/** An MCP server attached to one session (used for the Chorus team tools). */
export type McpServerSpec =
  | { name: string; transport: "http"; url: string; headers?: Record<string, string> }
  | {
      name: string;
      transport: "stdio";
      command: string;
      args: string[];
      env?: Record<string, string>;
    };

export interface OpenSessionOptions {
  /** Absolute working directory (project root or worktree). */
  cwd: string;
  model: ModelSelection;
  mode: PermissionMode;
  /** Continue an earlier native session; `fork` branches it into a new native session. */
  resume?: { nativeSessionId: string; fork: boolean };
  /** Role prompt for team agents; ignored when capabilities.supportsSystemPromptAppend is false. */
  systemPromptAppend?: string;
  /** Ignored when capabilities.supportsMcpInjection is false. */
  mcpServers?: McpServerSpec[];
  /** Aborts a slow startup; open() then rejects and leaves no child process behind. */
  signal?: AbortSignal;
  /** Start without the user's own settings layer. Adapters with no lean mode ignore it. */
  lean?: boolean;
  /**
   * With `lean`: still read the user's settings, because their permission rules and their model
   * backend must count, and leave out only their plugins, MCP servers, hooks and own skills. An
   * adapter that cannot tell their hooks from the project's leaves out both.
   */
  keepUserSettings?: boolean;
  /**
   * With `keepUserSettings`: the MCP servers the project sets up still start, as they would in a
   * session that is not lean. Adapters that cannot tell them from the user's ignore it.
   */
  keepProjectServers?: boolean;
  /**
   * With `keepUserSettings`: leave the hooks on when one of them can stop a tool. Without it such a
   * hook may be left out, and then no allow rule counts either. An adapter that cannot leave those
   * rules out keeps such a hook without being asked.
   */
  keepGuardHooks?: boolean;
  /**
   * Run no hooks, because the folder may hold settings another agent wrote. No allow rule counts
   * then that a hook may have limited; an adapter that cannot leave those rules out still runs the
   * user's own hooks that can stop a tool. Adapters with no hooks ignore it.
   */
  disableHooks?: boolean;
  /**
   * Neither read nor write the notes a CLI keeps for itself about a repository. All worktrees share
   * them, so one agent could tell another what to do there. Adapters without such notes ignore it.
   */
  disableMemory?: boolean;
  /**
   * An "always" approval lasts for this session and writes no settings file, because the folder is
   * thrown away. An adapter whose agent has no such approval offers none that lasts.
   */
  sessionGrantsOnly?: boolean;
}

export interface TurnInput {
  text: string;
  attachments: Attachment[];
}

/**
 * A live CLI session. Contract every adapter honours (enforced by the shared adapter test suite):
 * - `events` has exactly one consumer and ends after close() or process exit.
 * - Every turn ends with exactly one `turn.terminal`, after open items and requests are settled.
 *   What goes on in the background stays open: agents, whose requests can still be answered after
 *   it, and programs such as a dev server. `interrupt()` between turns stops both; with
 *   `turnOnly` it leaves them alone, because the turn that was meant has ended by itself.
 * - Methods guarded by a false capability reject with an error whose `code` is "unsupported".
 * - A crashed process yields `session.updated {status:"error"}` and, if a turn was running,
 *   `turn.terminal {status:"failed", sessionReusable:false}`; it never hangs.
 */
export interface ProviderSession {
  readonly capabilities: ProviderCapabilities;
  readonly events: AsyncIterable<AdapterEvent>;
  /** Null until the CLI reports it. Persist it to resume after a restart. */
  nativeSessionId(): string | null;
  /** Resolves once the CLI accepted the turn (not when it finishes). */
  startTurn(input: TurnInput): Promise<void>;
  /** Adds input to the running turn. Requires capabilities.supportsSteer. */
  steer(input: TurnInput): Promise<void>;
  interrupt(options?: { turnOnly?: boolean }): Promise<void>;
  respond(requestId: string, decision: RequestDecision): Promise<void>;
  /** Requires capabilities.supportsModelSwitch. Applies from the next turn. */
  setModel(model: ModelSelection): Promise<void>;
  /** Requires capabilities.supportsModeSwitch. */
  setMode(mode: PermissionMode): Promise<void>;
  /** Ends the session and its process tree. Idempotent. */
  close(): Promise<void>;
}

export interface ProviderAdapter {
  readonly profile: ProviderProfile;
  /** Static capabilities, known before any session opens. */
  capabilities(): ProviderCapabilities;
  /** Passive: finds the binary, reads its version and model list. Never opens a model session. */
  probe(): Promise<ProviderStatus>;
  /** Reads subscription quota through a supported CLI call; null when the CLI cannot say. */
  readQuota(): Promise<UsageSnapshot | null>;
  open(options: OpenSessionOptions): Promise<ProviderSession>;
}
