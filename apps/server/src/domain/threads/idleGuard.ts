import { ConflictError, type Thread } from "@chorus/core";

import { oneLine } from "@/lib/oneLine.js";

import { isActiveThreadStatus } from "./threadRecovery.js";

const NAMED = 3;
const NAME_LIMIT = 60;

/** The agents that go on although no turn of their chat runs any more. */
export interface AgentsAtWork {
  count: number;
  /** What each was asked to do; one whose words are not known is left out. */
  tasks: string[];
}

export interface ChatWork {
  isBusy: (threadId: string) => boolean;
  agentsAtWork: (threadId: string) => AgentsAtWork;
}

/** Whether a turn of the chat runs or waits, or agents of it go on. */
export function isAtWork(thread: Thread, work: ChatWork): boolean {
  return isActiveThreadStatus(thread.status) || work.isBusy(thread.id);
}

/** Refuses `action` while the chat is at work, and says what there is to wait for or to stop. */
export function requireIdle(thread: Thread, work: ChatWork, action: string): void {
  if (!isAtWork(thread, work)) return;
  const agents = work.agentsAtWork(thread.id);
  throw new ConflictError(
    agents.count === 0
      ? `Stop the running turn before ${action}`
      : `${describeAgents(agents)}, before ${action}.`,
  );
}

export interface OwnerWaits {
  turnWaitsForOwner: (threadId: string) => boolean;
  waitsForOwnerOnly: (threadId: string) => boolean;
}

/**
 * Refuses to put a chat away while something in it waits for the owner, who would not see it any
 * more. An agent that waits after its turn does not hold up archiving, which ends it.
 */
export function requireAnswered(
  threadId: string,
  waits: OwnerWaits,
  action: "archiving" | "settling",
): void {
  const isTurn = waits.turnWaitsForOwner(threadId);
  if (!isTurn && (action === "archiving" || !waits.waitsForOwnerOnly(threadId))) return;
  const work = isTurn ? "the running turn" : "its agents";
  throw new ConflictError(
    `This chat waits for your answer. Answer it, or stop ${work}, before ${action} it.`,
  );
}

function describeAgents(agents: AgentsAtWork): string {
  const { count } = agents;
  const names = namesOf(agents);
  return count === 1
    ? `An agent of this chat is still at work${names}. Wait for it, or stop it`
    : `${count} agents of this chat are still at work${names}. Wait for them, or stop them`;
}

/** What the agents do, in brackets and with a space before; empty when it is not known of any. */
export function namesOf({ count, tasks }: AgentsAtWork): string {
  const named = tasks.slice(0, NAMED).map((task) => `"${oneLine(task, NAME_LIMIT)}"`);
  if (named.length === 0) return "";
  const more = count > named.length ? ` and ${count - named.length} more` : "";
  return ` (${named.join(", ")}${more})`;
}
