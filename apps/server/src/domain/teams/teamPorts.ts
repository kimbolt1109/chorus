import type {
  ModelRef,
  RpcParams,
  RpcResult,
  SpecialistRole,
  TeamRun,
  TeamTask,
  WriteBoundary,
} from "@chorus/core";

export interface TeamToolDescriptor {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** Hints for the CLI that reads the list, by MCP's rules for `_meta`. */
  _meta?: Record<string, unknown>;
}

export interface TeamBridgeCallResult {
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
}

/** Loopback HTTP MCP bridge (ADR 009) consumed by api/teamMcpRoute.ts. */
export interface TeamBridgePort {
  isValidToken(token: string): boolean;
  /** The tools of the agent that holds this token. */
  listTools(token: string): TeamToolDescriptor[];
  handleToolCall(token: string, toolName: string, args: unknown): Promise<TeamBridgeCallResult>;
}

export interface CheckRunResult {
  command: string;
  passed: boolean;
  exitCode: number | null;
  /** The end of the output, short enough to quote. */
  tail: string;
  /** Much more of the output, for comparing two runs; absent means `tail` is all there is. */
  output?: string;
  /** Where stderr begins in `output`; absent when only one of the two streams is in it. */
  stderrStart?: number;
  /** Set when even `output` lost its start, so two runs cannot be matched line by line. */
  truncated?: boolean;
  /** How long the command ran; absent when that is not known. */
  durationMs?: number;
  /** Set when the run was stopped for taking too long, so it says nothing about the code. */
  timedOut?: boolean;
  /** Why the command could not be started or its output not be read. */
  error?: string;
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

export interface WorkerLessonRequest {
  run: TeamRun;
  task: TeamTask;
  /** Position among a best-of-N task's attempts, "proposal" for a debate, or null for one worker. */
  attempt: number | "proposal" | null;
}

export interface WorkerLessons {
  /** The text for the prompt, one rule each. */
  rules: readonly string[];
  used: string[];
  heldBack: string[];
}

/**
 * The playbook as the team engine sees it; implemented in domain/playbook. Nothing here throws into
 * a run, and reviewers and judges are never told which worker had which lesson.
 */
export interface LessonGuidePort {
  forPlanner(run: TeamRun): readonly string[];
  forWorker(request: WorkerLessonRequest): WorkerLessons;
  /** Scores a task after its first review; returns lines for the team feed. */
  taskReviewed(run: TeamRun, task: TeamTask): string[];
  /** Scores a worker that finished without a usable result: it did not pass the first time. */
  taskFailed(run: TeamRun, task: TeamTask, threadId: string): string[];
  /** Scores the attempts of a best-of-N task by the judge's choice. */
  attemptsJudged(run: TeamRun, task: TeamTask, winnerThreadId: string): string[];
  /**
   * The run reached its final gate, finished or failed, so it can be learned from. `post` adds a line
   * to the run's feed, later, when something was learned.
   */
  runSettled(runId: string, post: (text: string) => void): void;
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
  resume(params: RpcParams<"teams.resume">): Promise<{ ok: true }>;

  recoverOnStartup(): void;
  shutdown(): Promise<void>;
}
