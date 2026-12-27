import type { AdapterEvent, ProviderSession, TurnItem } from "@chorus/core";

import type { Store } from "@/domain/persistence/store.js";

import type { AgentsAtWork } from "./idleGuard.js";
import { endedWorkNotice } from "./sessionNotices.js";
import type { ThreadRuntime } from "./threadSessionRunner.js";
import { settleOpenItems } from "./threadRecovery.js";
import {
  keepReplySoFar,
  type ActiveTurn,
  type TerminalSignal,
  type TurnEventContext,
} from "./threadTurnEvents.js";

/** How long a held team turn waits for the CLI to take up what its agents found. */
export const WAKE_GRACE_MS = 15_000;

/** The turn this session's events belong to now: one the CLI started by itself goes first. */
export function turnOf(runtime: ThreadRuntime, session: ProviderSession): ActiveTurn | null {
  if (runtime.background?.session === session) return runtime.background;
  return runtime.active?.session === session ? runtime.active : null;
}

/** Whether a starting turn is one nobody asked for, such as a wake-up after background work. */
export function isSelfStartedTurn(
  runtime: ThreadRuntime,
  session: ProviderSession,
  event: Extract<AdapterEvent, { type: "turn.started" }>,
): boolean {
  if (runtime.background !== null) return false;
  const active = runtime.active;
  if (active === null) return true;
  // A held team turn goes on; any other turn has its own input still to be answered.
  return event.unprompted === true && !(active.session === session && active.held === true);
}

/** The CLI is at work without a turn of ours: in one it started by itself, or through its agents. */
export function worksUnattended(runtime: ThreadRuntime): boolean {
  return runtime.background !== null || (runtime.active === null && runtime.backgroundPending > 0);
}

/** The agents of an idle chat that are still at work, by what each was asked to do. */
export function agentsAtWork(
  runtime: ThreadRuntime,
  store: Pick<Store, "listItemsOfType">,
): AgentsAtWork {
  const tasks = [...new Set(runtime.itemRuns.values())]
    .flatMap((runId) => store.listItemsOfType(runId, "subagent"))
    .filter(({ status }) => status === "running")
    .map(({ name, description }) => description || name);
  return { count: runtime.backgroundAgents, tasks };
}

/** For a turn that has to replace the session; null when nothing goes on in its background. */
export function noticeOfWorkEndedBy(
  runId: string,
  runtime: ThreadRuntime,
  store: Pick<Store, "listItemsOfType">,
): TurnItem | null {
  if (runtime.backgroundPending === 0) return null;
  const agents = agentsAtWork(runtime, store);
  return endedWorkNotice(runId, agents, runtime.backgroundPending - agents.count);
}

export function releaseTurn(runtime: ThreadRuntime, turn: ActiveTurn): void {
  if (runtime.active === turn) runtime.active = null;
  if (runtime.background === turn) runtime.background = null;
}

export async function untilBackgroundSettles(runtime: ThreadRuntime): Promise<void> {
  while (runtime.background?.settled === false) await runtime.background.done;
}

/**
 * Keeps a team turn open when its result came while its agents still had something to say: the
 * team must not take the work as finished while they may still be writing it.
 */
export function holdTeamTurn(
  runtime: ThreadRuntime,
  active: ActiveTurn,
  terminal: TerminalSignal,
  accept: () => void,
): boolean {
  if (active.resolveTeam === undefined) return false;
  if (active.sawAgents !== true && runtime.backgroundAgents === 0) return false;
  if (terminal.status !== "completed" || !terminal.sessionReusable) return false;
  keepReplySoFar(active, terminal.tokens);
  active.held = true;
  active.sawAgents = false;
  acceptOnceAgentsAreDone(runtime, active, accept);
  return true;
}

/** Follows what a turn's events say about its agents and about the CLI going on by itself. */
export function followAgents(
  runtime: ThreadRuntime,
  active: ActiveTurn,
  event: AdapterEvent,
  accept: () => void,
): void {
  if (event.type === "background.updated") {
    if (runtime.backgroundAgents > 0) active.sawAgents = true;
    if (active.held === true) acceptOnceAgentsAreDone(runtime, active, accept);
  } else if (event.type === "turn.started" && active.held === true) {
    active.held = false;
    clearTimeout(active.acceptTimer);
  }
}

function acceptOnceAgentsAreDone(
  runtime: ThreadRuntime,
  active: ActiveTurn,
  accept: () => void,
): void {
  clearTimeout(active.acceptTimer);
  if (runtime.backgroundAgents > 0) return;
  active.acceptTimer = setTimeout(accept, WAKE_GRACE_MS);
  active.acceptTimer.unref?.();
}

/**
 * A subagent can report after its turn has ended, and a program such as a dev server can end after
 * it. Such items go back to the run that started them, and this says that they have.
 */
export function keepWithItsRun(
  runtime: ThreadRuntime,
  active: ActiveTurn | null,
  item: TurnItem,
): boolean {
  const owner =
    runtime.itemRuns.get(item.id) ??
    (item.parentItemId === undefined ? undefined : runtime.itemRuns.get(item.parentItemId));
  if (owner === undefined) {
    // Only a tool with background work reports late, and its item ids do not repeat.
    const reportsLate = active?.session?.capabilities.hasBackgroundWork === true;
    if (reportsLate && (item.type === "subagent" || isRunningCommand(item)))
      runtime.itemRuns.set(item.id, active.runId);
    return false;
  }
  // Its own agents report under it, so their items are found through it.
  if (item.type === "subagent") runtime.itemRuns.set(item.id, owner);
  else if (item.type === "command" && !isRunningCommand(item)) runtime.itemRuns.delete(item.id);
  if (owner === active?.runId) return false;
  runtime.paragraphBuffer.push(owner, item);
  return true;
}

function isRunningCommand(item: TurnItem): boolean {
  return item.type === "command" && item.status === "running";
}

/** The session of these runs' agents and programs has ended, so nothing they had open goes on. */
export function endAgentWork(ctx: TurnEventContext, runIds: ReadonlySet<string>): void {
  if (runIds.size === 0) return;
  // A snapshot written later than this would show the item as running again.
  for (const runId of runIds) ctx.paragraphBuffer.finishRun(runId);
  ctx.unitOfWork.run((tx) => {
    for (const runId of runIds) settleOpenItems(tx, ctx.threadId, runId, "interrupted");
  });
}
