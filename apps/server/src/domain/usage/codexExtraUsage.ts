import type { CodexThread } from "@/domain/usage/codexThreadTotals.js";
import { formatCompactCount } from "@/domain/usage/compactCount.js";

/** A thread whose tokens the stored rows do not fully cover, known only as a total. */
export interface CodexExtraThread {
  sessionId: string;
  /** The local day the thread began, which is the day its tokens are counted on. */
  day: string;
  model: string;
  projectPath: string | null;
  tokens: number;
}

export interface CodexExtraUsage {
  threads: readonly CodexExtraThread[];
  /** The first day any of the threads began. */
  since: string;
  /** One plain sentence saying what was added and how little detail it has. */
  note: string;
}

export interface CodexExtraInput {
  threads: readonly CodexThread[];
  /**
   * What the stored Codex rows account for in each session's total, whatever the range: its own use,
   * and for a fork the tokens its total took over from the session it was forked from.
   */
  seen: ReadonlyMap<string, number>;
  /** Whether an instant is inside the range being summarised. */
  isInRange: (at: Date) => boolean;
  /** The local day of an instant. */
  dayOf: (at: Date) => string;
}

/**
 * The tokens Codex counted for a thread beyond what the stored rows account for: `tokens - rows`, never
 * below zero, so a thread whose rows already cover it adds nothing and none is counted twice. Codex
 * deletes old rollout files but keeps each thread's total, which is how the rest is still known.
 */
export function planCodexExtraUsage(input: CodexExtraInput): CodexExtraUsage | null {
  const threads: CodexExtraThread[] = [];
  const counted = new Set<string>();
  for (const thread of input.threads) {
    if (counted.has(thread.id)) continue;
    counted.add(thread.id);
    const extra = thread.tokens - (input.seen.get(thread.id) ?? 0);
    if (!(extra > 0)) continue;
    const at = new Date(thread.createdAtMs);
    if (Number.isNaN(at.getTime()) || !input.isInRange(at)) continue;
    threads.push({
      sessionId: thread.id,
      day: input.dayOf(at),
      model: thread.model !== null && thread.model !== "" ? thread.model : "unknown",
      projectPath: thread.cwd !== null && thread.cwd !== "" ? thread.cwd : null,
      tokens: extra,
    });
  }
  const first = threads.map((thread) => thread.day).sort()[0];
  if (first === undefined) return null;
  const tokens = threads.reduce((sum, thread) => sum + thread.tokens, 0);
  const noun = threads.length === 1 ? "thread" : "threads";
  return {
    threads,
    since: first,
    note: `Includes ${formatCompactCount(tokens)} tokens from ${threads.length} ${noun} whose records Codex has since deleted or cut short, taken from its own per-thread totals and counted on the day each thread began: no input, output or cache split and no dollar value.`,
  };
}
