import type {
  ModelRef,
  RpcParams,
  RpcResult,
  SpecialistRole,
  TeamRun,
  WriteBoundary,
} from "@chorus/core";

export interface TeamToolDescriptor {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface TeamBridgeCallResult {
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
}

/** Loopback HTTP MCP bridge (ADR 009) consumed by api/teamMcpRoute.ts. */
export interface TeamBridgePort {
  isValidToken(token: string): boolean;
  listTools(): TeamToolDescriptor[];
  handleToolCall(token: string, toolName: string, args: unknown): Promise<TeamBridgeCallResult>;
}

export interface CheckRunResult {
  command: string;
  passed: boolean;
  exitCode: number | null;
  tail: string;
}

export interface CheckRunOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  env?: Record<string, string>;
}

/** Runs a project's shell check command in a worktree (implemented in infrastructure). */
export interface CheckCommandRunner {
  run(
    cwd: string,
    command: string,
    optionsOrSignal?: AbortSignal | CheckRunOptions,
  ): Promise<CheckRunResult>;
}

/** One dispatch from the Chief of Staff (the team engine) to a specialist, as GrokBot records it. */
export interface TeamHandoffRequest {
  toRole: SpecialistRole;
  assignee: ModelRef | null;
  objective: string;
  acceptanceChecks: readonly string[];
  writeBoundary: WriteBoundary;
}

/** Closes one recorded handoff when the specialist's work settles. */
export interface HandoffTicket {
  /**
   * Completes the handoff against the paths `touchedPaths` reports. The supplier only runs while
   * GrokBot is on. A boundary violation is recorded, never thrown; this never throws or rejects.
   */
  complete(touchedPaths: () => Promise<readonly string[]>): Promise<void>;
}

/** Records typed handoffs for GrokBot's layers; implemented in domain/orchestration. */
export interface HandoffRecorderPort {
  /** Never throws; with GrokBot off the returned ticket does nothing. */
  open(request: TeamHandoffRequest): HandoffTicket;
}

export interface TeamServicePort {
  create(params: RpcParams<"teams.create">): Promise<TeamRun>;
  approvePlan(params: RpcParams<"teams.approvePlan">): Promise<{ ok: true }>;
  rejectPlan(params: RpcParams<"teams.rejectPlan">): Promise<{ ok: true }>;
  assign(params: RpcParams<"teams.assign">): Promise<{ ok: true }>;
  retryTask(params: RpcParams<"teams.retryTask">): Promise<{ ok: true }>;
  skipTask(params: RpcParams<"teams.skipTask">): Promise<{ ok: true }>;
  post(params: RpcParams<"teams.post">): Promise<{ ok: true }>;
  finish(params: RpcParams<"teams.finish">): Promise<RpcResult<"teams.finish">>;
  feedback(params: RpcParams<"teams.feedback">): Promise<{ ok: true }>;
  cancel(params: RpcParams<"teams.cancel">): Promise<{ ok: true }>;

  recoverOnStartup(): void;
  shutdown(): Promise<void>;
}
