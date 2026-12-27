import type {
  Failure,
  McpServerSpec,
  ModelSelection,
  PermissionMode,
  RpcParams,
  RpcResult,
  TeamRole,
  Thread,
  TokenUsage,
  TurnInput,
} from "@chorus/core";

export interface CreateTeamThreadOptions {
  projectId: string;
  profileId: string;
  model: ModelSelection;
  mode: PermissionMode;
  title: string;
  worktree: { path: string; branch: string; baseRef: string } | null;
  team: { runId: string; taskId: string | null; role: TeamRole };
  parentThreadId?: string | null;
}

/** The place of a running agent among those its run may have at once. */
export interface TurnSeat {
  leave: () => void;
  /** Whether there is a place for it now. */
  isFree: () => boolean;
  /** Resolves when it has a place again, and at once when the signal aborts. */
  take: (signal?: AbortSignal) => Promise<void>;
}

export interface TeamTurnOptions {
  /** Given up while the turn waits long for a provider that does not answer. */
  seat?: TurnSeat;
  /** Somebody waits for this answer, so a provider that does not answer is not waited for. */
  isAwaited?: boolean;
  systemPromptAppend?: string;
  mcpServers?: McpServerSpec[];
  signal?: AbortSignal;
  /** Run no hooks, for a session that opens in a folder another agent writes to. */
  disableHooks?: boolean;
  /**
   * What the owner told the team stays out of this prompt and waits for the thread's next one: the
   * turn may answer only one narrow question.
   */
  withoutOwnerMessages?: boolean;
  /** Asks the agent for a better answer than the one its last turn ended with, in the same session. */
  isFollowUp?: boolean;
  /** Runs before a CLI is started for this turn, which fails when it throws; not in a live session. */
  beforeOpen?: () => Promise<void>;
  /** Gives the words of the prompt once more as it is sent, since the turn may have had to wait. */
  textAtStart?: () => string;
}

/** One thread holding a live provider session, as the Maintenance panel lists it. */
export interface ActiveThreadSession {
  id: string;
  label: string;
  profileId: string;
}

export interface TeamTurnOutcome {
  runId: string;
  status: "completed" | "interrupted" | "failed";
  finalText: string;
  failure: Failure | null;
  tokens: TokenUsage | null;
}

export interface ThreadSendOptions {
  /** Start a fresh provider session without injecting prior thread history once this turn dequeues. */
  freshSession?: boolean;
  /**
   * Sent by a paired device without write access. It is checked again when it starts, and dropped
   * unsent if by then the thread is one such a device may not instruct.
   */
  withoutWriteAccess?: boolean;
  /** The owner wrote the text themselves. */
  fromOwner?: boolean;
}

/** What is kept with a message about where it came from. */
export type MessageOrigin = Pick<ThreadSendOptions, "fromOwner"> & { clientMessageId?: string };

export interface ThreadServicePort {
  create(params: RpcParams<"threads.create">, options?: ThreadSendOptions): Promise<Thread>;
  send(
    params: RpcParams<"threads.send">,
    options?: ThreadSendOptions,
  ): Promise<RpcResult<"threads.send">>;
  interrupt(params: RpcParams<"threads.interrupt">): Promise<{ ok: true }>;
  respond(params: RpcParams<"threads.respond">): Promise<{ ok: true }>;
  update(params: RpcParams<"threads.update">): Promise<Thread>;
  delete(params: RpcParams<"threads.delete">): Promise<RpcResult<"threads.delete">>;
  history(params: RpcParams<"threads.history">): RpcResult<"threads.history">;
  fork(params: RpcParams<"threads.fork">): Promise<Thread>;
  revert(params: RpcParams<"threads.revert">): Promise<{ ok: true }>;
  listArchived(params: RpcParams<"threads.listArchived">): Thread[];
  /** Turns a scratch thread into a project without changing the thread's identity. */
  promoteScratch(
    params: RpcParams<"threads.promoteScratch">,
  ): Promise<RpcResult<"threads.promoteScratch">>;
  move(params: RpcParams<"threads.move">): Promise<Thread>;
  worktreeHealth(
    params: RpcParams<"threads.worktreeHealth">,
  ): Promise<RpcResult<"threads.worktreeHealth">>;
  recoverWorktree(params: RpcParams<"threads.recoverWorktree">): Promise<Thread>;
  reorder(params: RpcParams<"threads.reorder">): RpcResult<"threads.reorder">;

  gitStatus(params: RpcParams<"git.status">): Promise<RpcResult<"git.status">>;
  gitDiff(params: RpcParams<"git.diff">): Promise<RpcResult<"git.diff">>;
  gitCommits(params: RpcParams<"git.commits">): Promise<RpcResult<"git.commits">>;
  gitCommit(params: RpcParams<"git.commit">): Promise<RpcResult<"git.commit">>;
  gitPush(params: RpcParams<"git.push">): Promise<{ ok: true }>;
  gitOpenPullRequest(
    params: RpcParams<"git.openPullRequest">,
  ): Promise<RpcResult<"git.openPullRequest">>;
  gitListPullRequests(
    params: RpcParams<"git.listPullRequests">,
  ): Promise<RpcResult<"git.listPullRequests">>;
  gitGetPullRequest(
    params: RpcParams<"git.getPullRequest">,
  ): Promise<RpcResult<"git.getPullRequest">>;
  gitCommentPullRequest(params: RpcParams<"git.commentPullRequest">): Promise<{ ok: true }>;
  gitMergePullRequest(params: RpcParams<"git.mergePullRequest">): Promise<{ ok: true }>;
  gitLinkPullRequest(params: RpcParams<"git.linkPullRequest">): Promise<Thread>;
  gitBranches(params: RpcParams<"git.branches">): Promise<RpcResult<"git.branches">>;

  /** Internal primitives for the team engine so every team agent runs as a real thread. */
  createTeamThread(options: CreateTeamThreadOptions): Thread;
  runTeamTurn(
    threadId: string,
    input: TurnInput,
    options?: TeamTurnOptions,
  ): Promise<TeamTurnOutcome>;
  /**
   * Adds `input` to the turn the thread is in the middle of, when its CLI can take it; says whether
   * it did. It never starts a turn.
   */
  steerTeamTurn(threadId: string, input: TurnInput): Promise<boolean>;
  closeThreadSession(threadId: string): Promise<void>;
  /**
   * Puts the session of a team's thread to rest when it can safely resume later; says whether it
   * did. A dev server or another program it left running ends with it.
   */
  restThreadSession(threadId: string): Promise<boolean>;
  /**
   * Rests quiet sessions, the longest quiet first, until `isEnough` or none is left. It is asked
   * before each one. Returns the threads put to rest; `reason` goes to the log.
   */
  restQuietSessions(isEnough: () => boolean, reason: string): Promise<string[]>;
  /** Threads holding a live provider session right now, for the Maintenance panel. */
  listActiveSessions(): ActiveThreadSession[];

  recoverOnStartup(): void;
  shutdown(): Promise<void>;
}
