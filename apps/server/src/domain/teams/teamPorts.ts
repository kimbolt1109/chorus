import type { RpcParams, RpcResult, TeamRun } from "@chorus/core";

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
