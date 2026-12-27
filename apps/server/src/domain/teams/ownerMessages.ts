import {
  isOwnerInstruction,
  ownerInterjection,
  unreadOwnerMessages,
  withOwnerMessages,
  type OwnerMessageTarget,
  type TeamMessage,
  type Thread,
  type UnreadOwnerMessages,
} from "@chorus/core";

import type { Store } from "@/domain/persistence/store.js";
import type { ThreadServicePort } from "@/domain/threads/threadPorts.js";
import type { Logger } from "@/lib/logger.js";

import { MESSAGES_SEARCHED, type TeamPersistence } from "./teamPersistence.js";
import { overrideTeamTurns } from "./teamTurnOverride.js";

export interface OwnerMessagesDeps {
  store: Pick<Store, "getThread" | "listThreads" | "listTeamMessages">;
  persistence: Pick<TeamPersistence, "postMessage" | "updateMessages" | "requireRun">;
  threads: Pick<ThreadServicePort, "steerTeamTurn">;
  logger: Logger;
}

/**
 * Carries what the owner tells a run to its agents. An agent at work whose CLI can take a message is
 * given it at once; everyone else it is for finds it in the next prompt. Each message keeps the
 * threads it was given to, so nobody is told twice and the owner sees whether anyone has it.
 */
export class OwnerMessages {
  private readonly interjections = new Map<string, Promise<void>>();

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
      if (thread.team?.runId === runId && !isSideTurn(thread)) this.interject(thread);
    }
  }

  /** The same thread service, with the owner's unread messages in the prompt of each team turn. */
  tellBeforeTurns(threads: ThreadServicePort): ThreadServicePort {
    return overrideTeamTurns(threads, async (threadId, input, options) => {
      const thread = this.deps.store.getThread(threadId);
      const unread =
        options?.withoutOwnerMessages === true || thread === null ? null : this.unreadBy(thread);
      if (thread === null || unread === null) return threads.runTeamTurn(threadId, input, options);
      this.setGiven(thread, unread, true);
      let isHeard = false;
      try {
        const text = withOwnerMessages(input.text, unread);
        const outcome = await threads.runTeamTurn(threadId, { ...input, text }, options);
        isHeard = outcome.status === "completed";
        return outcome;
      } finally {
        // Whether a turn that broke off had read it is not known, and twice is better than never.
        if (!isHeard) this.setGiven(thread, unread, false);
      }
    });
  }

  /** One at a time for each thread, so that two messages in a row are not both told twice. */
  private interject(thread: Thread): void {
    const { threads, logger } = this.deps;
    const interjectNow = async (): Promise<void> => {
      const unread = this.unreadBy(thread);
      if (unread === null) return;
      const input = { text: ownerInterjection(unread), attachments: [] };
      if (await threads.steerTeamTurn(thread.id, input)) this.setGiven(thread, unread, true);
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

  private unreadBy(thread: Thread): UnreadOwnerMessages | null {
    if (thread.team === null) return null;
    const { runId, taskId } = thread.team;
    const messages = this.deps.store.listTeamMessages(runId, { limit: MESSAGES_SEARCHED });
    if (!messages.some(isOwnerInstruction)) return null;
    return unreadOwnerMessages(messages, { threadId: thread.id, taskId }, (id) => this.target(id));
  }

  private target(threadId: string): OwnerMessageTarget | null {
    const thread = this.deps.store.getThread(threadId);
    return thread?.team == null ? null : { taskId: thread.team.taskId, label: thread.title };
  }

  private setGiven(thread: Thread, { quoted }: UnreadOwnerMessages, isGiven: boolean): void {
    if (thread.team === null) return;
    this.deps.persistence.updateMessages(thread.team.runId, quoted, (message): TeamMessage => {
      const others = (message.deliveredTo ?? []).filter((id) => id !== thread.id);
      return { ...message, deliveredTo: isGiven ? [...others, thread.id] : others };
    });
  }
}

/** A helper that answers one question for a busy agent and is gone again. */
function isSideTurn(thread: Thread): boolean {
  return thread.parent !== null;
}
