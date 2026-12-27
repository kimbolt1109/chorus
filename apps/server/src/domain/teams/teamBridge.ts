import { randomBytes, randomUUID } from "node:crypto";

import type { TaskResult, TeamEvent, TeamMessage, TeamRole } from "@chorus/core";
import type { z } from "zod";

import type { StoreReader } from "@/domain/persistence/store.js";
import type { UnitOfWork } from "@/domain/streams/unitOfWork.js";

import { DEFAULT_INBOX_LIMIT, viewInbox } from "./teamInbox.js";
import { MESSAGES_SEARCHED } from "./teamPersistence.js";
import type { TeamBridgeCallResult, TeamBridgePort, TeamToolDescriptor } from "./teamPorts.js";
import { TeamRoster } from "./teamRoster.js";
import {
  AskAgentArgsSchema,
  MAX_MESSAGE_CHARS,
  ReportStatusArgsSchema,
  SubmitResultArgsSchema,
  TEAM_TOOLS,
  TeamInboxArgsSchema,
  TeamPostArgsSchema,
  TeamStatusArgsSchema,
} from "./teamTools.js";

export interface TeamAgentBinding {
  runId: string;
  taskId: string | null;
  threadId: string;
  role: TeamRole;
  label: string;
}

export interface AskAgentRequest {
  runId: string;
  targetThreadId: string;
  fromThreadId: string;
  fromLabel: string;
  question: string;
  signal: AbortSignal;
}

export type AskAgentHandler = (request: AskAgentRequest) => Promise<string>;

export interface TeamBridgeDeps {
  store: StoreReader;
  unitOfWork: UnitOfWork;
  clock?: () => string;
  idGenerator?: () => string;
  /** Maximum time an `ask_agent` side turn may take. Defaults to 60 seconds. */
  askTimeoutMs?: number;
  /** Default handler for `ask_agent` when no per-run handler is registered. */
  onAskAgent?: AskAgentHandler;
}

interface AgentSession {
  readonly token: string;
  readonly binding: TeamAgentBinding;
  submittedResult: TaskResult | null;
}

const DEFAULT_ASK_TIMEOUT_MS = 60_000;
/** What each other role ends its turn with. */
const OWED: Record<Exclude<TeamRole, "worker">, string> = {
  conductor: "End your reply with the chorus-plan block, or with the text you were asked for.",
  reviewer: "End your reply with a chorus-verdict block.",
  judge: "End your reply with a chorus-judge block.",
  resolver: "Finish the merge and say in your reply what you did.",
  fixer: "Fix the files and say in your reply what you did.",
};

/** Loopback HTTP MCP bridge (ADR 009) managing per-agent session tokens and team tool calls. */
export class TeamBridge implements TeamBridgePort {
  private readonly sessions = new Map<string, AgentSession>();
  /** Messages each thread of a run was shown; one thread can hold several tokens in turn. */
  private readonly seen = new Map<string, Map<string, Set<string>>>();
  private readonly askHandlers = new Map<string, AskAgentHandler>();
  private readonly activeAskCallers = new Map<string, number>();
  private readonly activeAskTargets = new Map<string, number>();
  private readonly clock: () => string;
  private readonly idGenerator: () => string;
  private readonly askTimeoutMs: number;

  constructor(private readonly deps: TeamBridgeDeps) {
    this.clock = deps.clock ?? (() => new Date().toISOString());
    this.idGenerator = deps.idGenerator ?? (() => randomUUID());
    this.askTimeoutMs = deps.askTimeoutMs ?? DEFAULT_ASK_TIMEOUT_MS;
  }

  mintToken(binding: TeamAgentBinding): string {
    const token = randomBytes(16).toString("hex");
    this.sessions.set(token, { token, binding, submittedResult: null });
    return token;
  }

  revokeToken(token: string): void {
    this.sessions.delete(token);
  }

  revokeRunTokens(runId: string): void {
    for (const [token, session] of this.sessions) {
      if (session.binding.runId === runId) this.sessions.delete(token);
    }
    this.seen.delete(runId);
  }

  revokeAll(): void {
    this.sessions.clear();
    this.askHandlers.clear();
    this.seen.clear();
  }

  getSubmittedResult(token: string): TaskResult | null {
    return this.sessions.get(token)?.submittedResult ?? null;
  }

  clearSubmittedResult(token: string): void {
    const session = this.sessions.get(token);
    if (session !== undefined) session.submittedResult = null;
  }

  registerRunAskHandler(runId: string, handler: AskAgentHandler): () => void {
    this.askHandlers.set(runId, handler);
    return () => {
      if (this.askHandlers.get(runId) === handler) this.askHandlers.delete(runId);
    };
  }

  isValidToken(token: string): boolean {
    return this.sessions.has(token);
  }

  listTools(token: string): TeamToolDescriptor[] {
    const role = this.sessions.get(token)?.binding.role;
    return TEAM_TOOLS.filter(({ name }) => name !== "submit_result" || role === "worker").map(
      (tool) => ({ ...tool }),
    );
  }

  async handleToolCall(
    token: string,
    toolName: string,
    args: unknown,
  ): Promise<TeamBridgeCallResult> {
    const session = this.sessions.get(token);
    if (session === undefined) {
      return errorResult("Invalid or revoked team agent token.");
    }

    switch (toolName) {
      case "team_status":
        return this.handleTeamStatus(session, args);
      case "team_post":
        return this.handleTeamPost(session, args);
      case "team_inbox":
        return this.handleTeamInbox(session, args);
      case "ask_agent":
        return this.handleAskAgent(session, args);
      case "report_status":
        return this.handleReportStatus(session, args);
      case "submit_result":
        return this.handleSubmitResult(session, args);
      default:
        return errorResult(`Unknown team tool "${toolName}".`);
    }
  }

  private handleTeamPost(session: AgentSession, args: unknown): TeamBridgeCallResult {
    const parsed = TeamPostArgsSchema.safeParse(args);
    if (!parsed.success) return validationError("team_post", parsed.error);
    const { to, text } = parsed.data;
    const isBoard = to === "all" || to === "user";
    const target = isBoard ? { threadId: to } : this.rosterOf(session).find(to);
    if ("error" in target) return errorResult(target.error);
    const message = this.appendMessage(session.binding, target.threadId, text);
    return okResult(JSON.stringify({ ok: true, messageId: message.id }));
  }

  private handleTeamStatus(session: AgentSession, args: unknown): TeamBridgeCallResult {
    const parsed = TeamStatusArgsSchema.safeParse(args ?? {});
    if (!parsed.success) return validationError("team_status", parsed.error);
    return okResult(this.rosterOf(session).status(session.binding.threadId));
  }

  private rosterOf({ binding }: AgentSession): TeamRoster {
    return new TeamRoster(this.deps.store, binding.runId);
  }

  private handleTeamInbox(session: AgentSession, args: unknown): TeamBridgeCallResult {
    const parsed = TeamInboxArgsSchema.safeParse(args ?? {});
    if (!parsed.success) return validationError("team_inbox", parsed.error);
    const { limit = DEFAULT_INBOX_LIMIT, all = false } = parsed.data;
    const { runId, threadId, taskId } = session.binding;
    const messages = this.deps.store.listTeamMessages(runId, { limit: MESSAGES_SEARCHED });
    const roster = this.rosterOf(session);
    const view = viewInbox({
      messages,
      reader: { threadId, taskId },
      seen: all ? null : this.seenBy(session.binding),
      limit,
      now: this.clock(),
      taskOf: (id) => roster.taskOf(id),
    });
    this.markSeen(session.binding, messages);
    this.markGiven(session.binding, messages, view.givenByOwner);
    return okResult(view.text);
  }

  private seenBy({ runId, threadId }: TeamAgentBinding): Set<string> {
    const byThread = this.seen.get(runId) ?? new Map<string, Set<string>>();
    this.seen.set(runId, byThread);
    const seen = byThread.get(threadId) ?? new Set<string>();
    byThread.set(threadId, seen);
    return seen;
  }

  private markSeen(binding: TeamAgentBinding, messages: readonly TeamMessage[]): void {
    const seen = this.seenBy(binding);
    for (const { id } of messages) seen.add(id);
  }

  /** What an agent read here need not be in its next prompt, and the owner sees that it arrived. */
  private markGiven(
    { runId, threadId }: TeamAgentBinding,
    messages: readonly TeamMessage[],
    ids: readonly string[],
  ): void {
    if (ids.length === 0) return;
    this.deps.unitOfWork.run((tx) => {
      for (const message of messages.filter(({ id }) => ids.includes(id))) {
        const next = { ...message, deliveredTo: [...(message.deliveredTo ?? []), threadId] };
        const event: TeamEvent = { type: "message.added", message: next };
        tx.putTeamMessage(next);
        tx.appendEvent(`team:${runId}`, event);
      }
    });
  }

  private async handleAskAgent(
    session: AgentSession,
    args: unknown,
  ): Promise<TeamBridgeCallResult> {
    const parsed = AskAgentArgsSchema.safeParse(args);
    if (!parsed.success) return validationError("ask_agent", parsed.error);

    const { binding } = session;
    const { to, targetThreadId: earlierName, question } = parsed.data;
    const target = this.rosterOf(session).find(to ?? earlierName ?? "");
    if ("error" in target) return errorResult(target.error);
    const targetThreadId = target.threadId;
    if (targetThreadId === binding.threadId) {
      return errorResult("Cannot ask yourself a question with ask_agent.");
    }
    if (
      (this.activeAskCallers.get(targetThreadId) ?? 0) > 0 ||
      (this.activeAskTargets.get(binding.threadId) ?? 0) > 0
    ) {
      return errorResult("Blocked recursive or cyclic ask_agent call.");
    }

    const targetThread = this.deps.store.getThread(targetThreadId);
    if (targetThread === null || targetThread.team === null) {
      return errorResult(`Target thread "${targetThreadId}" is not part of this team run.`);
    }

    const handler = this.askHandlers.get(binding.runId) ?? this.deps.onAskAgent;
    if (handler === undefined) {
      return errorResult("ask_agent is not currently active for this team run.");
    }

    this.appendMessage(binding, targetThreadId, question);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.askTimeoutMs);
    timer.unref();

    adjustCount(this.activeAskCallers, binding.threadId, 1);
    adjustCount(this.activeAskTargets, targetThreadId, 1);
    try {
      const answer = await handler({
        runId: binding.runId,
        targetThreadId,
        fromThreadId: binding.threadId,
        fromLabel: binding.label,
        question,
        signal: controller.signal,
      });
      const trimmed = truncateMessage(answer.trim() === "" ? "(no answer)" : answer.trim());
      const reply = this.appendMessage(
        {
          runId: binding.runId,
          taskId: targetThread.team.taskId,
          threadId: targetThread.id,
          role: targetThread.team.role,
          label: targetThread.title,
        },
        binding.threadId,
        trimmed,
      );
      this.markSeen(binding, [reply]);
      return okResult(trimmed);
    } catch (error) {
      const reason = controller.signal.aborted
        ? `timed out after ${this.askTimeoutMs}ms`
        : describeError(error);
      return errorResult(`ask_agent failed: ${reason}`);
    } finally {
      clearTimeout(timer);
      adjustCount(this.activeAskCallers, binding.threadId, -1);
      adjustCount(this.activeAskTargets, targetThreadId, -1);
    }
  }

  private handleReportStatus(session: AgentSession, args: unknown): TeamBridgeCallResult {
    const parsed = ReportStatusArgsSchema.safeParse(args);
    if (!parsed.success) return validationError("report_status", parsed.error);
    const message = this.appendMessage(session.binding, "all", parsed.data.message);
    return okResult(JSON.stringify({ ok: true, messageId: message.id }));
  }

  private handleSubmitResult(session: AgentSession, args: unknown): TeamBridgeCallResult {
    const { role } = session.binding;
    if (role !== "worker") {
      return errorResult(`Not stored: only a worker submits a task result. ${OWED[role]}`);
    }
    const parsed = SubmitResultArgsSchema.safeParse(args);
    if (!parsed.success) return validationError("submit_result", parsed.error);
    session.submittedResult = parsed.data;
    const notice = truncateMessage(`Submitted result: ${parsed.data.summary}`);
    this.appendMessage(session.binding, "all", notice);
    return okResult("Stored. A chorus-result block at the end of your reply replaces it.");
  }

  private appendMessage(binding: TeamAgentBinding, to: string, text: string): TeamMessage {
    const message: TeamMessage = {
      id: this.idGenerator(),
      runId: binding.runId,
      from: { role: binding.role, label: binding.label, threadId: binding.threadId },
      to,
      text: truncateMessage(text),
      at: this.clock(),
    };
    const event: TeamEvent = { type: "message.added", message };
    this.deps.unitOfWork.run((tx) => {
      tx.putTeamMessage(message);
      tx.appendEvent(`team:${binding.runId}`, event);
    });
    return message;
  }
}

function okResult(text: string): TeamBridgeCallResult {
  return { content: [{ type: "text", text }] };
}

function errorResult(text: string): TeamBridgeCallResult {
  return { content: [{ type: "text", text }], isError: true };
}

function validationError(toolName: string, error: z.ZodError): TeamBridgeCallResult {
  const details = error.issues
    .slice(0, 6)
    .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
    .join("; ");
  return errorResult(`Invalid arguments for "${toolName}": ${details}`);
}

function truncateMessage(text: string): string {
  return text.length <= MAX_MESSAGE_CHARS ? text : text.slice(0, MAX_MESSAGE_CHARS);
}

function adjustCount(map: Map<string, number>, key: string, delta: number): void {
  const next = (map.get(key) ?? 0) + delta;
  if (next <= 0) map.delete(key);
  else map.set(key, next);
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
