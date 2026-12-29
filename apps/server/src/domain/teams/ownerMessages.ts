import {
  isOwnerInstruction,
  ownerInterjection,
  unreadOwnerMessages,
  withOwnerMessages,
  type OwnerMessageTarget,
  type TeamMessage,
  type Thread,
  type TurnInput,
  type UnreadOwnerMessages,
} from "@chorus/core";

import type { Store } from "@/domain/persistence/store.js";
import type {
  TeamTurnOptions,
  TeamTurnOutcome,
  ThreadServicePort,
} from "@/domain/threads/threadPorts.js";
import { isActiveThreadStatus } from "@/domain/threads/threadRecovery.js";
import type { Logger } from "@/lib/logger.js";

import { MESSAGES_SEARCHED, type TeamPersistence } from "./teamPersistence.js";
import { overrideTeamTurns } from "./teamTurnOverride.js";

export interface OwnerMessagesDeps {
  store: Pick<Store, "getThread" | "listThreads" | "listTeamMessages">;
  persistence: Pick<TeamPersistence, "note" | "postMessage" | "requireRun" | "updateMessages">;
  threads: Pick<ThreadServicePort, "steerTeamTurn">;
  logger: Logger;
}

/** A team turn that was started and has not ended. */
interface OpenTurn {
  /** It answers one narrow question, so it is told nothing. */
  isSide: boolean;
  /** Ids of the messages in its prompt. */
  quoted: readonly string[];
  /** Ids of all the messages its agent was given, in the prompt or since. */
  told: Set<string>;
  hasFailed: boolean;
}

/**
 * Carries what the owner tells a run to its agents. An agent at work whose CLI can take a message is
 * given it at once; everyone else it is for finds it in the next prompt. Each message keeps the
 * threads it was given to, so nobody is told twice and the owner sees whether anyone has it.
 */
export class OwnerMessages {
  private readonly interjections = new Map<string, Promise<void>>();
  /** By thread, the one that runs first; the others wait for it. */
  private readonly turns = new Map<string, OpenTurn[]>();

  constructor(private readonly deps: OwnerMessagesDeps) {}

  /** Stores a message and gives it to the agents that can take it now. `to` "user" is only a note. */
  post(runId: string, to: string, text: string): void {
    const { persistence, store } = this.deps;
    const run = persistence.requireRun(runId);
    const from = { role: "user" as const, label: "User", threadId: null };
    if (to === "user") {
      persistence.postMessage(runId, from, to, text);
      return;
    }
    persistence.postMessage(runId, from, to, text, { deliveredTo: [] });
    for (const thread of store.listThreads({ projectId: run.projectId, includeArchived: true })) {
      if (thread.team?.runId === runId && this.canBeTold(thread)) this.interject(thread);
    }
  }

  /** The same thread service, with the owner's unread messages in the prompt of each team turn. */
  tellBeforeTurns(threads: ThreadServicePort): ThreadServicePort {
    return overrideTeamTurns(threads, async (threadId, input, options) => {
      const thread = this.deps.store.getThread(threadId);
      if (thread === null) return threads.runTeamTurn(threadId, input, options);
      const isSide = options?.withoutOwnerMessages === true;
      const turn: OpenTurn = { isSide, quoted: [], told: new Set(), hasFailed: false };
      this.turns.set(threadId, [...(this.turns.get(threadId) ?? []), turn]);
      let isHeard = false;
      try {
        const outcome = await (isSide
          ? threads.runTeamTurn(threadId, input, options)
          : this.runTold(threads, thread, turn, input, options));
        isHeard = outcome.status === "completed";
        return outcome;
      } finally {
        this.close(threadId, turn);
        turn.hasFailed = !isHeard;
        // Whether a turn that broke off had read it is not known, and twice is better than never.
        if (!isHeard) this.setGiven(thread, [...turn.told], false);
      }
    });
  }

  private runTold(
    threads: ThreadServicePort,
    thread: Thread,
    turn: OpenTurn,
    input: TurnInput,
    options: TeamTurnOptions | undefined,
  ): Promise<TeamTurnOutcome> {
    const tellAll = (): string => {
      const unread = this.unreadBy(thread, turn.quoted);
      if (unread === null) return input.text;
      this.setGiven(
        thread,
        unread.quoted.filter((id) => !turn.quoted.includes(id)),
        true,
      );
      turn.quoted = unread.quoted;
      for (const id of unread.quoted) turn.told.add(id);
      return withOwnerMessages(input.text, unread);
    };
    // It may wait for another turn of its thread, during which its agent cannot be told anything.
    const waiting = { ...options, textAtStart: tellAll };
    return threads.runTeamTurn(thread.id, { ...input, text: tellAll() }, waiting);
  }

  private close(threadId: string, turn: OpenTurn): void {
    const others = (this.turns.get(threadId) ?? []).filter((open) => open !== turn);
    if (others.length === 0) this.turns.delete(threadId);
    else this.turns.set(threadId, others);
  }

  /** Whether a turn is running that may be told something: a team's, or one the owner started. */
  private canBeTold(thread: Thread): boolean {
    const turn = this.turns.get(thread.id)?.[0];
    return turn === undefined ? isActiveThreadStatus(thread.status) : !turn.isSide;
  }

  /** One at a time for each thread, so that two messages in a row are not both told twice. */
  private interject(thread: Thread): void {
    const { threads, logger } = this.deps;
    const interjectNow = async (): Promise<void> => {
      if (!this.canBeTold(thread)) return;
      const turn = this.turns.get(thread.id)?.[0];
      const unread = this.unreadBy(thread);
      if (unread === null) return;
      const input = { text: ownerInterjection(unread), attachments: [] };
      if (!(await threads.steerTeamTurn(thread.id, input))) return;
      if (turn?.hasFailed === true) return;
      for (const id of unread.quoted) turn?.told.add(id);
      this.setGiven(thread, unread.quoted, true);
    };
    const mine = (this.interjections.get(thread.id) ?? Promise.resolve())
      .then(interjectNow)
      .catch((error: unknown) => {
        logger.warn("could not give a message to a running agent; it waits for the next turn", {
          threadId: thread.id,
          error,
        });
      })
      .finally(() => {
        if (this.interjections.get(thread.id) === mine) this.interjections.delete(thread.id);
      });
    this.interjections.set(thread.id, mine);
  }

  /** What the thread has not been given; the messages in `quoted` count as not given either. */
  private unreadBy(thread: Thread, quoted: readonly string[] = []): UnreadOwnerMessages | null {
    if (thread.team === null) return null;
    const { runId, taskId } = thread.team;
    const messages = this.deps.store
      .listTeamMessages(runId, { limit: MESSAGES_SEARCHED })
      .map((message) =>
        quoted.includes(message.id) ? withoutReader(message, thread.id) : message,
      );
    if (!messages.some(isOwnerInstruction)) return null;
    return unreadOwnerMessages(messages, { threadId: thread.id, taskId }, (id) => this.target(id));
  }

  private target(threadId: string): OwnerMessageTarget | null {
    const thread = this.deps.store.getThread(threadId);
    return thread?.team == null ? null : { taskId: thread.team.taskId, label: thread.title };
  }

  private setGiven(thread: Thread, messageIds: readonly string[], isGiven: boolean): void {
    if (thread.team === null || messageIds.length === 0) return;
    const { runId } = thread.team;
    const { persistence } = this.deps;
    const mark = (message: TeamMessage): TeamMessage => {
      const others = withoutReader(message, thread.id);
      if (!isGiven) return others;
      return { ...others, deliveredTo: [...(others.deliveredTo ?? []), thread.id] };
    };
    // A turn neither fails nor loses its answer because this cannot be saved now.
    persistence.note(() => {
      persistence.updateMessages(runId, messageIds, mark);
    });
  }
}

function withoutReader(message: TeamMessage, threadId: string): TeamMessage {
  const others = (message.deliveredTo ?? []).filter((id) => id !== threadId);
  return { ...message, deliveredTo: others };
}
